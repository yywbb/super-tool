use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::thread::sleep;
use std::time::{Duration, Instant};

#[cfg(windows)]
use std::os::windows::io::AsRawHandle;
use tauri::Manager;
#[cfg(windows)]
use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
#[cfg(windows)]
use windows_sys::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
    SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
    JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
};

const BACKEND_HOST: &str = "127.0.0.1";
const START_PORT: u16 = 7777;
const MAX_PORT_OFFSET: u16 = 30;

struct BackendState {
    child: Mutex<Option<Child>>,
    port: u16,
    #[cfg(windows)]
    _job: Option<WindowsJob>,
}

struct SpawnedBackend {
    child: Child,
    #[cfg(windows)]
    job: Option<WindowsJob>,
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .setup(|app| {
            if cfg!(debug_assertions) {
                app.handle().plugin(
                    tauri_plugin_log::Builder::default()
                        .level(log::LevelFilter::Info)
                        .build(),
                )?;
            }

            let project_root = resolve_project_root()?;
            let port = find_open_port(START_PORT, MAX_PORT_OFFSET)?;
            let launched = spawn_backend(&project_root, port)?;

            app.manage(BackendState {
                child: Mutex::new(Some(launched.child)),
                port,
                #[cfg(windows)]
                _job: launched.job,
            });

            wait_for_backend(port, Duration::from_secs(20))?;
            let backend_url = format!("http://{BACKEND_HOST}:{port}/");

            tauri::WebviewWindowBuilder::new(
                app,
                "main",
                tauri::WebviewUrl::External(backend_url.parse().map_err(std::io::Error::other)?),
            )
            .title("Super Tool Desktop")
            .decorations(false)
            .inner_size(1280.0, 840.0)
            .min_inner_size(1080.0, 680.0)
            .resizable(true)
            .build()
            .map_err(std::io::Error::other)?;

            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("failed to build tauri app");

    app.run(|app_handle, event| {
        if matches!(
            event,
            tauri::RunEvent::Exit | tauri::RunEvent::ExitRequested { .. }
        ) {
            stop_backend(app_handle);
        }
    });
}

fn resolve_project_root() -> std::io::Result<PathBuf> {
    let cwd = std::env::current_dir()?;
    if cwd.join("dist").join("cli").join("main.js").exists() {
        return Ok(cwd);
    }

    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    match manifest_dir.parent() {
        Some(parent) => Ok(parent.to_path_buf()),
        None => Err(std::io::Error::other("failed to resolve project root")),
    }
}

fn find_open_port(start: u16, max_offset: u16) -> std::io::Result<u16> {
    for offset in 0..=max_offset {
        let candidate = start + offset;
        if TcpListener::bind((BACKEND_HOST, candidate)).is_ok() {
            return Ok(candidate);
        }
    }

    Err(std::io::Error::other(format!(
        "no open port found in range {start}..={}",
        start + max_offset
    )))
}

fn spawn_backend(project_root: &Path, port: u16) -> std::io::Result<SpawnedBackend> {
    let server_entry = project_root.join("dist").join("cli").join("main.js");
    if !server_entry.exists() {
        return Err(std::io::Error::other(format!(
            "backend entry missing: {}. run `npm run build:server` first.",
            server_entry.display()
        )));
    }

    let mut command = Command::new("node");
    command
        .arg(server_entry)
        .arg("serve")
        .arg("--host")
        .arg(BACKEND_HOST)
        .arg("--port")
        .arg(port.to_string())
        .current_dir(project_root)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        command.creation_flags(CREATE_NO_WINDOW);
    }

    let child = command.spawn()?;

    #[cfg(windows)]
    let job = match WindowsJob::new_kill_on_close()
        .and_then(|job| job.assign_process(&child).map(|()| job))
    {
        Ok(job) => Some(job),
        Err(error) => {
            eprintln!("warning: failed to enable crash-safe backend cleanup: {error}");
            None
        }
    };

    Ok(SpawnedBackend {
        child,
        #[cfg(windows)]
        job,
    })
}

fn wait_for_backend(port: u16, timeout: Duration) -> std::io::Result<()> {
    let started = Instant::now();
    while started.elapsed() < timeout {
        if TcpStream::connect((BACKEND_HOST, port)).is_ok() {
            return Ok(());
        }
        sleep(Duration::from_millis(120));
    }

    Err(std::io::Error::other(
        "backend failed to start within timeout",
    ))
}

fn stop_backend(app: &tauri::AppHandle) {
    if let Some(state) = app.try_state::<BackendState>() {
        let mut locked = match state.child.lock() {
            Ok(guard) => guard,
            Err(_) => return,
        };

        let Some(mut child) = locked.take() else {
            return;
        };

        request_backend_shutdown(state.port);
        let exited = wait_for_child_exit(&mut child, Duration::from_secs(8)).unwrap_or(false);
        if !exited {
            let _ = force_kill_backend_tree(&mut child);
        }
        let _ = child.wait();
    }
}

fn request_backend_shutdown(port: u16) {
    let address = format!("{BACKEND_HOST}:{port}");
    let socket_addr = match address.parse() {
        Ok(addr) => addr,
        Err(_) => return,
    };

    let mut stream = match TcpStream::connect_timeout(&socket_addr, Duration::from_millis(900)) {
        Ok(stream) => stream,
        Err(_) => return,
    };

    let _ = stream.set_write_timeout(Some(Duration::from_secs(1)));
    let _ = stream.set_read_timeout(Some(Duration::from_secs(1)));
    let request = format!(
        "POST /api/system/shutdown HTTP/1.1\r\nHost: {BACKEND_HOST}:{port}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n"
    );
    let _ = stream.write_all(request.as_bytes());
    let mut buf = [0_u8; 128];
    let _ = stream.read(&mut buf);
}

fn wait_for_child_exit(child: &mut Child, timeout: Duration) -> std::io::Result<bool> {
    let started = Instant::now();
    while started.elapsed() < timeout {
        if child.try_wait()?.is_some() {
            return Ok(true);
        }
        sleep(Duration::from_millis(120));
    }
    Ok(child.try_wait()?.is_some())
}

fn force_kill_backend_tree(child: &mut Child) -> std::io::Result<()> {
    #[cfg(windows)]
    {
        let status = Command::new("taskkill")
            .arg("/PID")
            .arg(child.id().to_string())
            .arg("/T")
            .arg("/F")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();

        if status.as_ref().map(|code| !code.success()).unwrap_or(true) {
            child.kill()?;
        }
        return Ok(());
    }

    #[cfg(not(windows))]
    {
        child.kill()?;
        Ok(())
    }
}

#[cfg(windows)]
struct WindowsJob {
    handle: usize,
}

#[cfg(windows)]
impl WindowsJob {
    fn new_kill_on_close() -> std::io::Result<Self> {
        let handle = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
        if handle.is_null() {
            return Err(std::io::Error::last_os_error());
        }

        let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = unsafe { std::mem::zeroed() };
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;

        let handle_for_call = handle;
        let status = unsafe {
            SetInformationJobObject(
                handle_for_call,
                JobObjectExtendedLimitInformation,
                &info as *const _ as *const std::ffi::c_void,
                std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            )
        };
        if status == 0 {
            unsafe {
                CloseHandle(handle);
            }
            return Err(std::io::Error::last_os_error());
        }

        Ok(Self {
            handle: handle as usize,
        })
    }

    fn assign_process(&self, child: &Child) -> std::io::Result<()> {
        let job_handle = self.handle as HANDLE;
        let process_handle = child.as_raw_handle() as HANDLE;
        let status = unsafe { AssignProcessToJobObject(job_handle, process_handle) };
        if status == 0 {
            return Err(std::io::Error::last_os_error());
        }
        Ok(())
    }
}

#[cfg(windows)]
impl Drop for WindowsJob {
    fn drop(&mut self) {
        if self.handle != 0 {
            let handle = self.handle as HANDLE;
            unsafe {
                CloseHandle(handle);
            }
        }
    }
}
