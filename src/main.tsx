import { StrictMode, Component, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import App from "./App";
import "./i18n";

class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  render() {
    if (this.state.error) {
      return (
        <div style={{ padding: 24, color: "#dadada", background: "#181818", minHeight: "100vh", fontFamily: "monospace" }}>
          <h2 style={{ marginBottom: 12 }}>Flint failed to render</h2>
          <pre style={{ whiteSpace: "pre-wrap", color: "#e06c75" }}>{this.state.error.message}</pre>
        </div>
      );
    }
    return this.props.children;
  }
}

try {
  const raw = localStorage.getItem('flint-settings');
  if (raw) {
    const parsed = JSON.parse(raw);
    if (parsed?.theme) {
      const themeMap: Record<string, string> = {
        graphite: 'dark',
        sunset: 'amber',
      };
      document.body.dataset.theme = themeMap[parsed.theme] || parsed.theme;
    }
  }
} catch {
  // Ignore malformed local settings
}

if (!document.body.dataset.theme) {
  document.body.dataset.theme = 'dark';
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>
);
