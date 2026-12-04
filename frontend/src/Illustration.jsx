/**
 * Illustrations for InkFlow.
 *
 * - default export <Illustration />  : team + whiteboard drawing (signed-in home screen).
 *                                      Colors follow the light/dark theme through CSS classes (see App.css).
 * - <AvatarStack />                   : A / S / J avatars used on the landing page.
 * - <FeatureVisual variant="ai|team|build" /> : small visuals at the top of the feature cards.
 */

export function AvatarStack({ size = 32 }) {
  const style = { width: size, height: size };

  return (
    <div className="avatars" aria-hidden="true">
      <span className="avatar avatar--a" style={style}>A</span>
      <span className="avatar avatar--s" style={style}>S</span>
      <span className="avatar avatar--j" style={style}>J</span>
    </div>
  );
}

const iconProps = {
  width: 20,
  height: 20,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 2,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  'aria-hidden': true
};

export function FeatureVisual({ variant = 'ai' }) {
  if (variant === 'team') {
    return (
      <div className="fv">
        <AvatarStack size={40} />
        <span className="fv-caption">Your team, in sync</span>
      </div>
    );
  }

  if (variant === 'build') {
    return (
      <div className="fv">
        <span className="fv-tool">
          <svg {...iconProps}>
            <path d="M12 20h9M16.5 3.5a2.1 2.1 0 013 3L7 19l-4 1 1-4z" />
          </svg>
        </span>
        <span className="fv-tool fv-tool--dashed">
          <svg {...iconProps}>
            <path d="M12 3l9 9-9 9-9-9z" />
          </svg>
        </span>
        <span className="fv-tool fv-tool--ink">
          <svg {...iconProps}>
            <path d="M5 12l5 5L20 7" />
          </svg>
        </span>
      </div>
    );
  }

  return (
    <div className="fv">
      <span className="fv-chip">Idea</span>
      <span className="fv-chip fv-chip--ink">AI</span>
      <span className="fv-chip fv-chip--accent">Diagram</span>
    </div>
  );
}

function Illustration() {
  return (
    <div className="illustration-content">
      <svg
        className="team-illustration"
        viewBox="0 0 600 440"
        role="img"
        aria-label="Illustration of a team collaborating around ideas on a whiteboard"
        xmlns="http://www.w3.org/2000/svg"
      >
        <defs>
          <filter id="boardShadow" x="-20%" y="-20%" width="140%" height="150%">
            <feDropShadow
              dx="0"
              dy="9"
              stdDeviation="8"
              floodColor="#000000"
              floodOpacity="0.07"
            />
          </filter>
        </defs>

        {/* Main whiteboard */}
        <g filter="url(#boardShadow)">
          <rect
            className="ill-board"
            x="80"
            y="65"
            width="440"
            height="300"
            rx="18"
            strokeWidth="4"
          />
          <path
            className="ill-stroke"
            d="M80 105 H520"
            strokeWidth="3"
          />
          <circle className="ill-fill" cx="105" cy="85" r="5" />
          <circle className="ill-fill" cx="125" cy="85" r="5" />
          <circle className="ill-fill" cx="145" cy="85" r="5" />
        </g>

        {/* Sticky notes */}
        <g transform="rotate(-5 170 165)">
          <rect
            x="135"
            y="132"
            width="78"
            height="62"
            rx="5"
            fill="#F5F1E7"
            stroke="#333"
            strokeWidth="2"
          />
          <path
            d="M149 151 H195 M149 163 H186"
            stroke="#777"
            strokeWidth="3"
            strokeLinecap="round"
          />
        </g>

        <g transform="rotate(5 440 165)">
          <rect
            x="404"
            y="130"
            width="75"
            height="60"
            rx="5"
            fill="#EDEAF7"
            stroke="#333"
            strokeWidth="2"
          />
          <path
            d="M418 150 H462 M418 162 H454"
            stroke="#777"
            strokeWidth="3"
            strokeLinecap="round"
          />
        </g>

        {/* Light bulb */}
        <g>
          <path
            className="ill-bulb"
            d="M272 193
              C272 159 298 139 325 146
              C351 152 363 179 352 204
              C345 219 336 226 336 243
              H292
              C292 226 280 214 272 193Z"
            strokeWidth="4"
            strokeLinejoin="round"
          />

          <path
            className="ill-stroke"
            d="M299 242 H338 M302 253 H335 M307 264 H330"
            strokeWidth="4"
            strokeLinecap="round"
          />

          <path
            className="ill-stroke"
            d="M310 242
              C310 218 296 195 301 180
              C306 164 320 174 317 190
              C314 207 325 220 325 242"
            fill="none"
            strokeWidth="4"
            strokeLinecap="round"
          />

          {/* Light rays */}
          <path
            className="ill-stroke"
            d="M313 119 V101 M268 135 L255 120 M359 134 L373 119
              M250 181 H232 M379 181 H398"
            strokeWidth="4"
            strokeLinecap="round"
          />
        </g>

        {/* Diagram arrows */}
        <path
          d="M220 220 C242 202 257 201 275 207"
          fill="none"
          stroke="#777"
          strokeWidth="3"
          strokeLinecap="round"
        />
        <path
          d="M265 198 L276 207 L263 214"
          fill="none"
          stroke="#777"
          strokeWidth="3"
          strokeLinecap="round"
        />

        <path
          d="M365 278 C388 297 414 294 431 276"
          fill="none"
          stroke="#777"
          strokeWidth="3"
          strokeLinecap="round"
        />
        <path
          d="M418 274 L432 275 L426 288"
          fill="none"
          stroke="#777"
          strokeWidth="3"
          strokeLinecap="round"
        />

        {/* Left collaborator */}
        <g>
          <circle className="ill-fill" cx="72" cy="252" r="27" />
          <path
            className="ill-fill"
            d="M42 285
              Q72 265 102 285
              L119 393 H25Z"
          />
          <path
            className="ill-stroke"
            d="M96 309 L151 246"
            fill="none"
            strokeWidth="14"
            strokeLinecap="round"
          />
          <path
            d="M146 248 L164 229"
            fill="none"
            stroke="#D8B79D"
            strokeWidth="10"
            strokeLinecap="round"
          />
          <path
            className="ill-stroke"
            d="M164 229 L177 212"
            fill="none"
            strokeWidth="4"
            strokeLinecap="round"
          />
        </g>

        {/* Right collaborator */}
        <g>
          <circle className="ill-fill" cx="535" cy="250" r="27" />
          <path
            d="M505 282
              Q535 265 565 285
              L584 393 H490Z"
            fill="#777B83"
          />
          <path
            className="ill-stroke"
            d="M505 308 L464 251"
            fill="none"
            strokeWidth="13"
            strokeLinecap="round"
          />
          <path
            d="M465 251 L449 235"
            fill="none"
            stroke="#D8B79D"
            strokeWidth="9"
            strokeLinecap="round"
          />
        </g>

        {/* Center collaborator */}
        <g>
          <circle className="ill-fill" cx="302" cy="352" r="27" />
          <path
            d="M266 386
              Q302 367 338 386
              L355 440 H248Z"
            fill="#A29ABF"
          />
        </g>

        {/* Decorative small sparkles */}
        <path
          d="M42 123 L48 109 L54 123 L68 129 L54 135 L48 149 L42 135 L28 129Z"
          fill="#E8E3F6"
          stroke="#8E83BD"
          strokeWidth="1.5"
        />

        <path
          d="M487 215 L492 205 L497 215 L507 220 L497 225 L492 235 L487 225 L477 220Z"
          fill="#E6F1E9"
          stroke="#88A991"
          strokeWidth="1.5"
        />
      </svg>
    </div>
  );
}

export default Illustration;