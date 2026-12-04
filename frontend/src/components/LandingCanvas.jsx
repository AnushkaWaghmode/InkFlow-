import { useState } from 'react';

/**
 * Large "product preview" on the landing page.
 * Purely visual: an idea becomes an AI-generated flowchart while teammates'
 * cursors move around. Clicking "Generate" replays the reveal animation.
 * It does not call the backend and does not touch the real Board.
 */
export default function LandingCanvas() {
  const [run, setRun] = useState(0);

  return (
    <div className="lc">
      <div className="lc-bar">
        <div className="lc-bar-left">
          <span className="lc-dot" />
          <span className="lc-dot" />
          <span className="lc-dot" />
          <span className="lc-title">Product launch plan</span>
        </div>

        <div className="lc-bar-right">
          <span className="lc-presence">3 people here</span>
          <span className="lc-share" aria-hidden="true">Share</span>
        </div>
      </div>

      <div className="lc-stage">
        <svg
          viewBox="0 0 1100 440"
          width="100%"
          role="img"
          aria-label="A whiteboard where an idea becomes an AI-generated flowchart, with teammates' cursors visible"
          className="lc-svg"
        >
          <defs>
            <marker
              id="lc-arrowhead"
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="7"
              markerHeight="7"
              orient="auto"
            >
              <path d="M1 1l8 4-8 4z" className="lc-marker" />
            </marker>
          </defs>

          {/* Idea note */}
          <rect x="84" y="56" width="210" height="120" rx="12" className="lc-note" />
          <text x="104" y="92" className="lc-note-title">Idea</text>
          <text x="104" y="120" className="lc-note-text">Guided first board</text>
          <text x="104" y="142" className="lc-note-text">for new teams</text>

          {/* Idea -> AI -> Flowchart */}
          <path d="M298 116h74" className="lc-arrow" markerEnd="url(#lc-arrowhead)" />
          <rect x="376" y="88" width="150" height="56" rx="14" className="lc-node-ink" />
          <text x="451" y="122" textAnchor="middle" className="lc-label-on-ink">Generate with AI</text>

          <path d="M530 116h74" className="lc-arrow" markerEnd="url(#lc-arrowhead)" />
          <rect x="608" y="88" width="150" height="56" rx="14" className="lc-node-accent" />
          <text x="683" y="122" textAnchor="middle" className="lc-label">Flowchart</text>

          {/* Generated flow: replays when "Generate" is clicked */}
          <g key={run}>
            <path
              d="M683 148v52"
              className="lc-arrow lc-reveal"
              style={{ animationDelay: '0.1s' }}
              markerEnd="url(#lc-arrowhead)"
            />

            <g className="lc-reveal" style={{ animationDelay: '0.25s' }}>
              <rect x="380" y="204" width="130" height="52" rx="12" className="lc-node" />
              <text x="445" y="236" textAnchor="middle" className="lc-label-sm">Sign up</text>
            </g>

            <path
              d="M514 230h44"
              className="lc-arrow lc-reveal"
              style={{ animationDelay: '0.4s' }}
              markerEnd="url(#lc-arrowhead)"
            />

            <g className="lc-reveal" style={{ animationDelay: '0.55s' }}>
              <rect x="562" y="204" width="130" height="52" rx="12" className="lc-node" />
              <text x="627" y="236" textAnchor="middle" className="lc-label-sm">Invite team</text>
            </g>

            <path
              d="M696 230h44"
              className="lc-arrow lc-reveal"
              style={{ animationDelay: '0.7s' }}
              markerEnd="url(#lc-arrowhead)"
            />

            <g className="lc-reveal" style={{ animationDelay: '0.85s' }}>
              <rect x="744" y="204" width="130" height="52" rx="12" className="lc-node" />
              <text x="809" y="236" textAnchor="middle" className="lc-label-sm">First board</text>
            </g>
          </g>

          {/* Collaborator cursors */}
          <g className="lc-cursor lc-cursor-1">
            <path d="M900 150l16 40 8-14 14-6z" className="lc-cursor-accent" />
            <rect x="926" y="178" width="46" height="26" rx="13" className="lc-cursor-accent" />
            <text x="949" y="196" textAnchor="middle" className="lc-cursor-text lc-cursor-text--accent">Sam</text>
          </g>

          <g className="lc-cursor lc-cursor-2">
            <path d="M230 250l16 40 8-14 14-6z" className="lc-cursor-ink" />
            <rect x="260" y="278" width="38" height="26" rx="13" className="lc-cursor-ink" />
            <text x="279" y="296" textAnchor="middle" className="lc-cursor-text">Jo</text>
          </g>
        </svg>

        <div className="lc-prompt">
          <span className="lc-prompt-text">Describe a diagram, e.g. user signup flow</span>

          <button
            type="button"
            className="primary-btn"
            onClick={() => setRun((r) => r + 1)}
          >
            Generate
          </button>
        </div>
      </div>
    </div>
  );
}