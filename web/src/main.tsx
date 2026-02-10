import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { ModalProvider } from "@/components/modal-provider";
import { App } from "./App";
import "./globals.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ModalProvider>
      <App />
    </ModalProvider>
  </StrictMode>
);
