import {
  type ForwardedRef,
  type HTMLAttributes,
  type MouseEvent as ReactMouseEvent,
  type UIEvent as ReactUIEvent,
  forwardRef,
  useCallback,
  useEffect,
  useRef,
  useState
} from "react";

import { cn } from "@/lib/utils";

interface CustomScrollbarProps extends HTMLAttributes<HTMLDivElement> {
  hideDelay?: number;
}

function assignRef(ref: ForwardedRef<HTMLDivElement>, node: HTMLDivElement | null): void {
  if (typeof ref === "function") {
    ref(node);
    return;
  }

  if (ref) {
    ref.current = node;
  }
}

export const CustomScrollbar = forwardRef<HTMLDivElement, CustomScrollbarProps>(function CustomScrollbar(
  { className, children, hideDelay = 320, onMouseEnter, onMouseLeave, onScroll, ...props },
  forwardedRef
) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const hideTimerRef = useRef<number | null>(null);
  const dragDisposeRef = useRef<(() => void) | null>(null);

  const [thumbHeight, setThumbHeight] = useState(0);
  const [thumbTop, setThumbTop] = useState(0);
  const [visible, setVisible] = useState(false);

  const clearHideTimer = useCallback(() => {
    if (hideTimerRef.current) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
  }, []);

  const showScrollbar = useCallback(() => {
    clearHideTimer();
    setVisible(true);
  }, [clearHideTimer]);

  const scheduleHide = useCallback(
    (delay = hideDelay) => {
      clearHideTimer();
      hideTimerRef.current = window.setTimeout(() => {
        setVisible(false);
        hideTimerRef.current = null;
      }, delay);
    },
    [clearHideTimer, hideDelay]
  );

  const updateThumb = useCallback(() => {
    const container = containerRef.current;
    if (!container) {
      return;
    }

    const scrollableHeight = container.scrollHeight - container.clientHeight;
    if (scrollableHeight <= 1) {
      setThumbHeight(0);
      setThumbTop(0);
      return;
    }

    const trackPadding = 8;
    const trackHeight = Math.max(container.clientHeight - trackPadding, 0);
    const nextThumbHeight = Math.max(24, (container.clientHeight / container.scrollHeight) * trackHeight);
    const maxThumbTop = Math.max(trackHeight - nextThumbHeight, 0);
    const nextThumbTop = maxThumbTop === 0 ? 0 : (container.scrollTop / scrollableHeight) * maxThumbTop;

    setThumbHeight(nextThumbHeight);
    setThumbTop(nextThumbTop);
  }, []);

  useEffect(() => {
    updateThumb();
  }, [children, updateThumb]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) {
      return;
    }

    const observer = new ResizeObserver(() => {
      updateThumb();
    });
    observer.observe(container);

    const content = container.firstElementChild;
    if (content) {
      observer.observe(content);
    }

    const handleWindowResize = () => {
      updateThumb();
    };
    window.addEventListener("resize", handleWindowResize);

    return () => {
      observer.disconnect();
      window.removeEventListener("resize", handleWindowResize);
    };
  }, [updateThumb]);

  useEffect(() => {
    return () => {
      clearHideTimer();
      if (dragDisposeRef.current) {
        dragDisposeRef.current();
        dragDisposeRef.current = null;
      }
    };
  }, [clearHideTimer]);

  const setContainerNode = useCallback(
    (node: HTMLDivElement | null) => {
      containerRef.current = node;
      assignRef(forwardedRef, node);
    },
    [forwardedRef]
  );

  const handleScroll = useCallback(
    (event: ReactUIEvent<HTMLDivElement>) => {
      updateThumb();
      showScrollbar();
      scheduleHide();
      onScroll?.(event);
    },
    [onScroll, scheduleHide, showScrollbar, updateThumb]
  );

  const handleMouseEnter = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      showScrollbar();
      updateThumb();
      onMouseEnter?.(event);
    },
    [onMouseEnter, showScrollbar, updateThumb]
  );

  const handleMouseLeave = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      scheduleHide(120);
      onMouseLeave?.(event);
    },
    [onMouseLeave, scheduleHide]
  );

  const handleThumbDragStart = useCallback(
    (event: ReactMouseEvent<HTMLButtonElement>) => {
      event.preventDefault();
      event.stopPropagation();

      const container = containerRef.current;
      if (!container || thumbHeight <= 0) {
        return;
      }

      showScrollbar();
      const startClientY = event.clientY;
      const startScrollTop = container.scrollTop;
      const scrollableHeight = container.scrollHeight - container.clientHeight;
      const trackHeight = Math.max(container.clientHeight - 8, 0);
      const draggableHeight = Math.max(trackHeight - thumbHeight, 1);

      const handleMouseMove = (mouseEvent: MouseEvent) => {
        const deltaY = mouseEvent.clientY - startClientY;
        container.scrollTop = startScrollTop + (deltaY * scrollableHeight) / draggableHeight;
      };

      const handleMouseUp = () => {
        window.removeEventListener("mousemove", handleMouseMove);
        window.removeEventListener("mouseup", handleMouseUp);
        dragDisposeRef.current = null;
        scheduleHide(160);
      };

      dragDisposeRef.current = () => {
        window.removeEventListener("mousemove", handleMouseMove);
        window.removeEventListener("mouseup", handleMouseUp);
      };

      window.addEventListener("mousemove", handleMouseMove);
      window.addEventListener("mouseup", handleMouseUp);
    },
    [scheduleHide, showScrollbar, thumbHeight]
  );

  const handleTrackClick = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      const container = containerRef.current;
      if (!container || thumbHeight <= 0) {
        return;
      }

      const trackBounds = event.currentTarget.getBoundingClientRect();
      const trackHeight = Math.max(container.clientHeight - 8, 0);
      const maxThumbTop = Math.max(trackHeight - thumbHeight, 0);
      const scrollableHeight = container.scrollHeight - container.clientHeight;
      const clickOffset = event.clientY - trackBounds.top - thumbHeight / 2 - 4;
      const clampedTop = Math.min(Math.max(clickOffset, 0), maxThumbTop);

      if (maxThumbTop > 0) {
        container.scrollTop = (clampedTop / maxThumbTop) * scrollableHeight;
      } else {
        container.scrollTop = 0;
      }

      showScrollbar();
      scheduleHide();
    },
    [scheduleHide, showScrollbar, thumbHeight]
  );

  const shouldRenderThumb = thumbHeight > 0;

  return (
    <div className="relative h-full min-h-0">
      <div
        {...props}
        ref={setContainerNode}
        onMouseEnter={handleMouseEnter}
        onMouseLeave={handleMouseLeave}
        onScroll={handleScroll}
        className={cn("custom-scroll-host h-full min-h-0 overflow-x-hidden overflow-y-auto", className)}
      >
        {children}
      </div>

      {shouldRenderThumb ? (
        <div
          aria-hidden="true"
          className={cn(
            "pointer-events-none absolute inset-y-1 right-1 z-20 w-2.5 transition-opacity duration-150",
            visible ? "opacity-100" : "opacity-0"
          )}
        >
          <div
            className="pointer-events-auto absolute inset-0 rounded-full bg-slate-500/10"
            onMouseDown={handleTrackClick}
          />
          <button
            type="button"
            tabIndex={-1}
            aria-hidden="true"
            className="pointer-events-auto absolute left-0 w-2.5 rounded-full bg-slate-600/45 shadow-[inset_0_0_0_1px_rgba(255,255,255,0.18)] transition-colors hover:bg-slate-600/60 active:bg-slate-700/70"
            style={{
              height: `${thumbHeight}px`,
              transform: `translateY(${thumbTop}px)`
            }}
            onMouseDown={handleThumbDragStart}
          />
        </div>
      ) : null}
    </div>
  );
});
