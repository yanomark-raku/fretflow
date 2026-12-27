"use client";

import React from "react";
import { AlertCircle, RotateCcw } from "lucide-react";

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: "" };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error?.message || "予期しないエラーが発生しました。",
    };
  }

  componentDidCatch(error: Error) {
    console.error("[FretFlow ErrorBoundary]", error);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div
          style={{
            minHeight: "100vh",
            display: "grid",
            placeItems: "center",
            padding: "1.5rem",
            background: "var(--bg-canvas)",
            color: "var(--text-primary)",
          }}
        >
          <div
            style={{
              maxWidth: 460,
              width: "100%",
              padding: "1.5rem",
              borderRadius: "var(--radius-lg)",
              background: "var(--bg-surface)",
              border: "1px solid var(--border-default)",
              textAlign: "center",
            }}
          >
            <AlertCircle
              size={32}
              style={{ color: "var(--accent-terracotta)", marginBottom: "0.75rem" }}
            />
            <h2 style={{ fontSize: "1.1rem", marginBottom: "0.5rem" }}>
              処理中にエラーが発生しました
            </h2>
            <p
              style={{
                fontSize: "0.85rem",
                color: "var(--text-secondary)",
                marginBottom: "1.2rem",
                lineHeight: 1.55,
              }}
            >
              {this.state.message}
              <br />
              動画や音声ファイルが大きい場合は、30〜45秒ほどにトリミングしてからお試しください。
            </p>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                this.setState({ hasError: false, message: "" });
                window.location.reload();
              }}
            >
              <RotateCcw size={15} />
              スタジオを再読み込み
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
