import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles/fonts.ts";
import "./styles/pmDesignSystem.css";
import "./styles.css";
import { App } from "./App.tsx";
import { ErrorBoundary } from "./components/ErrorBoundary.tsx";
import { initializeThemeBeforeRender } from "./lib/theme.ts";
import { ThemeProvider } from "./theme/ThemeProvider.tsx";

initializeThemeBeforeRender();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ErrorBoundary scopeLabel="AI Office Suite">
      <ThemeProvider>
        <App />
      </ThemeProvider>
    </ErrorBoundary>
  </StrictMode>,
);
