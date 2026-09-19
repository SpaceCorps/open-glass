import React, { useState } from "react";
import { DEFAULT_OPTICAL_PARAMS, type OpticalParams } from "@open-glass/core";
import {
  GlassButton,
  GlassCard,
  GlassDock,
  GlassNavbar,
  GlassProvider,
  GlassWindow,
} from "@open-glass/react";
import { ControlsPanel } from "./components/ControlsPanel";
import { DesktopDemo } from "./demos/DesktopDemo";
import { FormsDemo } from "./demos/FormsDemo";
import { VisionOSDemo } from "./demos/VisionOSDemo";

type ShowcaseView = "desktop" | "visionos" | "components" | "forms";

export const App: React.FC = () => {
  const [view, setView] = useState<ShowcaseView>("desktop");
  const [optical, setOptical] = useState<Required<OpticalParams>>({
    ...DEFAULT_OPTICAL_PARAMS,
  });
  const [captureEnabled, setCaptureEnabled] = useState(true);
  const [captureFps, setCaptureFps] = useState(30);
  // Depth of the demo's floating-card layer. The document layer behind it is fixed at 480px.
  const [nearBandDepth, setNearBandDepth] = useState(80);

  return (
    <GlassProvider captureUnderlying={captureEnabled} captureFps={captureFps}>
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          minHeight: "100vh",
          background: "#090a12",
        }}
      >
        {/* Top Navbar */}
        <header
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "1rem 2rem",
            borderBottom: "1px solid rgba(255,255,255,0.1)",
            background: "rgba(15, 15, 22, 0.8)",
            backdropFilter: "blur(20px)",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
            <span style={{ fontSize: "1.75rem" }}>💎</span>
            <div>
              <div style={{ fontWeight: 700, fontSize: "1.125rem", letterSpacing: "-0.02em" }}>
                Open Glass
              </div>
              <div style={{ fontSize: "0.75rem", color: "#888" }}>Apple Glass UI for the web</div>
            </div>
          </div>

          <div
            style={{
              display: "flex",
              background: "rgba(255,255,255,0.06)",
              borderRadius: "12px",
              padding: "4px",
              border: "1px solid rgba(255,255,255,0.1)",
            }}
          >
            {(["desktop", "visionos", "components", "forms"] as const).map((v) => (
              <button
                key={v}
                type="button"
                onClick={() => setView(v)}
                style={{
                  background: view === v ? "rgba(255,255,255,0.18)" : "transparent",
                  border: "none",
                  borderRadius: "8px",
                  padding: "6px 16px",
                  color: view === v ? "#fff" : "#a0a0b0",
                  fontWeight: 500,
                  fontSize: "0.8125rem",
                  cursor: "pointer",
                  transition: "all 0.15s ease",
                }}
              >
                {v === "desktop"
                  ? "macOS Desktop"
                  : v === "visionos"
                    ? "visionOS Spatial"
                    : v === "components"
                      ? "Component Catalog"
                      : "Form Controls"}
              </button>
            ))}
          </div>

          <a
            href="https://github.com/SpaceCorps/open-glass"
            target="_blank"
            rel="noreferrer"
            style={{
              display: "flex",
              alignItems: "center",
              gap: "8px",
              padding: "6px 14px",
              borderRadius: "10px",
              background: "rgba(255,255,255,0.06)",
              border: "1px solid rgba(255,255,255,0.1)",
              color: "#d8d8e4",
              fontSize: "0.8125rem",
              fontWeight: 500,
              textDecoration: "none",
            }}
          >
            <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
              <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82a7.4 7.4 0 0 1 2-.27c.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8Z" />
            </svg>
            GitHub
          </a>
        </header>

        {/* Main Content Area */}
        <div style={{ display: "flex", flex: 1, padding: "1.5rem", gap: "1.5rem" }}>
          {/* Main Stage */}
          <main style={{ flex: 1, minWidth: 0 }}>
            {view === "desktop" && (
              <DesktopDemo optical={optical} nearBandDepth={nearBandDepth} />
            )}
            {view === "visionos" && <VisionOSDemo optical={optical} />}
            {view === "forms" && <FormsDemo optical={optical} />}
            {view === "components" && (
              <div
                style={{
                  display: "flex",
                  flexDirection: "column",
                  gap: "2rem",
                  padding: "2rem",
                  borderRadius: "24px",
                  background: "linear-gradient(135deg, #1e1e2f 0%, #151522 50%, #0d0d17 100%)",
                  border: "1px solid rgba(255,255,255,0.1)",
                }}
              >
                <section>
                  <h2 style={{ fontSize: "1.25rem", marginBottom: "1rem" }}>GlassCard</h2>
                  <div
                    style={{
                      display: "grid",
                      gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))",
                      gap: "16px",
                    }}
                  >
                    <GlassCard optical={optical} elevation="flat">
                      <h3>Flat Elevation</h3>
                      <p style={{ opacity: 0.8, fontSize: "0.875rem" }}>
                        Subtle frosted glass for inline groupings.
                      </p>
                    </GlassCard>
                    <GlassCard optical={optical} elevation="raised">
                      <h3>Raised Elevation</h3>
                      <p style={{ opacity: 0.8, fontSize: "0.875rem" }}>
                        Standard glass elevation with specular edge highlights.
                      </p>
                    </GlassCard>
                    <GlassCard optical={optical} elevation="floating">
                      <h3>Floating Elevation</h3>
                      <p style={{ opacity: 0.8, fontSize: "0.875rem" }}>
                        Deep drop shadow and intense rim reflection.
                      </p>
                    </GlassCard>
                  </div>
                </section>

                <section>
                  <h2 style={{ fontSize: "1.25rem", marginBottom: "1rem" }}>GlassButton</h2>
                  <div style={{ display: "flex", gap: "12px", flexWrap: "wrap" }}>
                    <GlassButton optical={optical} variant="primary">
                      Primary Tactile
                    </GlassButton>
                    <GlassButton optical={optical} variant="secondary">
                      Secondary Action
                    </GlassButton>
                    <GlassButton optical={optical} variant="ghost">
                      Ghost Transparent
                    </GlassButton>
                  </div>
                </section>

                <section>
                  <h2 style={{ fontSize: "1.25rem", marginBottom: "1rem" }}>GlassNavbar</h2>
                  <GlassNavbar optical={optical} sticky={false} style={{ borderRadius: "12px" }}>
                    <span style={{ fontWeight: 600 }}>Glass Navigation Bar</span>
                    <span style={{ opacity: 0.8, fontSize: "0.875rem" }}>Search & Actions</span>
                  </GlassNavbar>
                </section>

                <section>
                  <h2 style={{ fontSize: "1.25rem", marginBottom: "1rem" }}>GlassWindow</h2>
                  <GlassWindow
                    title="Component Preview"
                    optical={optical}
                    style={{ maxWidth: "400px" }}
                  >
                    <p style={{ margin: 0, fontSize: "0.875rem", opacity: 0.9 }}>
                      Nested glass window within the component catalog.
                    </p>
                  </GlassWindow>
                </section>

                <section>
                  <h2 style={{ fontSize: "1.25rem", marginBottom: "1rem" }}>GlassDock</h2>
                  <GlassDock
                    optical={optical}
                    items={[
                      { id: "1", label: "Item 1", icon: <span>🌟</span> },
                      { id: "2", label: "Item 2", icon: <span>⚡</span> },
                      { id: "3", label: "Item 3", icon: <span>🔥</span> },
                      { id: "4", label: "Item 4", icon: <span>💎</span> },
                    ]}
                  />
                </section>
              </div>
            )}
          </main>

          {/* Controls Sidebar */}
          <aside>
            <ControlsPanel
              optical={optical}
              onChange={setOptical}
              onReset={() => setOptical({ ...DEFAULT_OPTICAL_PARAMS })}
              captureEnabled={captureEnabled}
              onCaptureEnabledChange={setCaptureEnabled}
              captureFps={captureFps}
              onCaptureFpsChange={setCaptureFps}
              nearBandDepth={nearBandDepth}
              onNearBandDepthChange={setNearBandDepth}
            />
          </aside>
        </div>
      </div>
    </GlassProvider>
  );
};
