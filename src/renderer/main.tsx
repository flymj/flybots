import { createRoot } from "react-dom/client"
import { App } from "./app.tsx"
import { DesktopWindow } from "./components/DesktopWindow.tsx"

createRoot(document.getElementById("root")!).render(<DesktopWindow api={window.flybots}><App /></DesktopWindow>)
