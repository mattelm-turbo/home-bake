import { Component } from "react";

// Shown instead of a blank page when a screen crashes, or when an old tab asks for a file a new
// version has replaced. Plain styles only: it must work when the rest of the app doesn't.
export class ErrorScreen extends Component {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error) { console.error("[app] crashed:", error); }
  render() {
    if (!this.state.failed) return this.props.children;
    const btn = { minHeight: 44, padding: "0 20px", borderRadius: 12, fontSize: 15, fontWeight: 600, cursor: "pointer", border: "1.5px solid #c2410c" };
    return <div role="alert" style={{ minHeight: "100vh", boxSizing: "border-box", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", textAlign: "center", padding: 24, background: "#faf7f2", color: "#1c1917", fontFamily: "Inter, system-ui, sans-serif" }}>
      <h1 style={{ fontSize: 22, margin: "0 0 8px" }}>Something went wrong</h1>
      <p style={{ fontSize: 15, lineHeight: 1.5, margin: "0 0 20px", maxWidth: 340 }}>Reload the page to carry on. The items in your order are saved.</p>
      <div style={{ display: "flex", gap: 10, flexWrap: "wrap", justifyContent: "center" }}>
        <button type="button" style={{ ...btn, background: "#c2410c", color: "#fff" }} onClick={() => window.location.reload()}>Reload</button>
        <button type="button" style={{ ...btn, background: "#fff", color: "#c2410c" }} onClick={() => window.location.assign("/")}>Go to Browse</button>
      </div>
    </div>;
  }
}
