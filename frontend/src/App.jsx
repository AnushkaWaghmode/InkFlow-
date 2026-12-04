import { useState, useEffect } from 'react';
import './App.css';
import Illustration, { AvatarStack, FeatureVisual } from './Illustration';
import LandingCanvas from './components/LandingCanvas';
import { BoardScreen } from './Board';

const API_URL = (import.meta.env.VITE_API_URL || 'http://127.0.0.1:8000').replace(/\/+$/, '');

const formatLastEdited = (value) => {
  const date = value ? new Date(value) : null;
  if (!date || Number.isNaN(date.getTime())) return 'No edits yet';
  return `Edited ${new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(date)}`;
};

/* Small inline icons used by the landing page */
const iconProps = {
  width: 18,
  height: 18,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 2,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  'aria-hidden': true
};

const ArrowIcon = () => (
  <svg {...iconProps}>
    <path d="M5 12h14M13 6l6 6-6 6" />
  </svg>
);

const SunIcon = () => (
  <svg {...iconProps} width={20} height={20}>
    <circle cx="12" cy="12" r="4" />
    <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
  </svg>
);

const MoonIcon = () => (
  <svg {...iconProps} width={20} height={20}>
    <path d="M21 12.8A9 9 0 1111.2 3a7 7 0 009.8 9.8z" />
  </svg>
);

function App() {
  const [darkMode, setDarkMode] = useState(() => {
    try {
      return localStorage.getItem('inkflow_theme') === 'dark';
    } catch {
      return false;
    }
  });
  const [screen, setScreen] = useState('auth');
  const [authMode, setAuthMode] = useState('login');

  const [roomId, setRoomId] = useState('');
  const [activeRoom, setActiveRoom] = useState(null);
  const [inputRoom, setInputRoom] = useState('');
  const [boards, setBoards] = useState([]);
  const [boardsLoading, setBoardsLoading] = useState(false);
  const [boardsError, setBoardsError] = useState('');
  const [boardMessage, setBoardMessage] = useState('');
  const [boardMessageIsError, setBoardMessageIsError] = useState(false);
  const [deletingBoardId, setDeletingBoardId] = useState('');

  const [loading, setLoading] = useState(false);
  const [checkingAuth, setCheckingAuth] = useState(true);
  const [user, setUser] = useState(null);

  const [authData, setAuthData] = useState({
    username: '',
    email: '',
    password: ''
  });

  // Landing-page form feedback (replaces alert() on the sign-in card only)
  const [showPassword, setShowPassword] = useState(false);
  const [authError, setAuthError] = useState('');
  const [authNotice, setAuthNotice] = useState('');

  const getToken = () => sessionStorage.getItem('inkflow_token');

  const loadBoards = async (token = getToken()) => {
    if (!token) {
      setBoards([]);
      return false;
    }

    setBoardsLoading(true);
    setBoardsError('');
    try {
      const response = await fetch(`${API_URL}/rooms`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.detail || 'Unable to load saved boards');
      }
      setBoards(Array.isArray(data) ? data : []);
      return true;
    } catch (error) {
      setBoardsError(error.message || 'Unable to load saved boards');
      return false;
    } finally {
      setBoardsLoading(false);
    }
  };

  const upsertBoard = (room) => {
    setBoards((previous) => [
      room,
      ...previous.filter((board) => board.room_id !== room.room_id),
    ].sort((left, right) => (
      new Date(right.last_edited_at).getTime() -
      new Date(left.last_edited_at).getTime()
    )));
  };

  // ========================================
  // THEME PERSISTENCE
  // ========================================

  useEffect(() => {
    try {
      localStorage.setItem('inkflow_theme', darkMode ? 'dark' : 'light');
    } catch {
      /* storage unavailable: ignore */
    }
  }, [darkMode]);

  // ========================================
  // SESSION VALIDATION
  // ========================================
  useEffect(() => {
  let cancelled = false;
  const verifySession = async () => {
    const token = getToken();

    if (!token) {
      setCheckingAuth(false);
      return;
    }

    try {
      const response = await fetch(`${API_URL}/auth/me`, {
        headers: {
          Authorization: `Bearer ${token}`,
        },
      });

      if (!response.ok) {
        throw new Error("Session expired");
      }

      const data = await response.json();
      if (cancelled) return;
      setUser(data);
      setScreen("home");
      await loadBoards(token);
    } catch {
      if (cancelled) return;
      sessionStorage.removeItem("inkflow_token");
      setUser(null);
      setScreen("auth");
    } finally {
      if (!cancelled) setCheckingAuth(false);
    }
  };

  verifySession();
  return () => { cancelled = true; };
}, []);
      
  // ========================================
  // AUTHENTICATION
  // ========================================

  const handleAuthChange = (e) => {
    const { name, value } = e.target;

    setAuthData(previous => ({
      ...previous,
      [name]: value
    }));
  };

  const switchAuthMode = (mode) => {
    if (mode === authMode) return;

    setAuthMode(mode);
    setAuthError('');
    setAuthNotice('');
    setShowPassword(false);

    setAuthData({
      username: '',
      email: authData.email,
      password: ''
    });
  };

  const handleAuth = async (e) => {
    e.preventDefault();

    setAuthError('');
    setAuthNotice('');

    try {
      setLoading(true);

      const endpoint = authMode === 'login'
        ? '/auth/login'
        : '/auth/register';

      const payload = authMode === 'login'
        ? {
            email: authData.email,
            password: authData.password
          }
        : {
            username: authData.username,
            email: authData.email,
            password: authData.password
          };

      const response = await fetch(`${API_URL}${endpoint}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(payload)
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.detail || 'Authentication failed');
      }

      if (authMode === 'register') {
        setAuthMode('login');
        setShowPassword(false);
        setAuthNotice('Account created. Please sign in.');

        setAuthData({
          username: '',
          email: authData.email,
          password: ''
        });

        return;
      }

      sessionStorage.setItem('inkflow_token', data.access_token);

      setUser(data.user);
      await loadBoards(data.access_token);

      setAuthData({
        username: '',
        email: '',
        password: ''
      });

      setScreen('home');

    } catch (error) {
      setAuthError(error.message || 'Unable to connect to InkFlow');
    } finally {
      setLoading(false);
    }
  };

  // ========================================
  // LOGOUT
  // ========================================

  const logout = () => {
    sessionStorage.removeItem('inkflow_token');

    setUser(null);
    setRoomId('');
    setActiveRoom(null);
    setInputRoom('');
    setBoards([]);
    setBoardsError('');
    setBoardMessage('');
    setBoardMessageIsError(false);
    setScreen('auth');
    setAuthMode('login');
    setAuthError('');
    setAuthNotice('');
  };

  // ========================================
  // CREATE BOARD
  // ========================================

  const createBoard = async () => {
    const token = getToken();

    if (!token || !user) {
      alert('Please log in first.');
      logout();
      return;
    }

    try {
      setLoading(true);

      const response = await fetch(`${API_URL}/rooms`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`
        }
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.detail || 'Unable to create room');
      }

      setRoomId(data.room_id);
      setActiveRoom(data);
      upsertBoard(data);
      setScreen('create');

    } catch (error) {
      alert(error.message || 'Backend connection failed');
    } finally {
      setLoading(false);
    }
  };

  // ========================================
  // JOIN BOARD
  // ========================================

  const joinBoard = async () => {
    const id = inputRoom.trim().toUpperCase();
    const token = getToken();

    if (!id) {
      alert('Please enter a Room ID');
      return;
    }

    if (!token || !user) {
      alert('Please log in first.');
      logout();
      return;
    }

    try {
      setLoading(true);

      const response = await fetch(
        `${API_URL}/rooms/join?room_id=${encodeURIComponent(id)}`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`
          }
        }
      );

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.detail || 'Unable to join room');
      }

      setRoomId(data.room_id);
      setActiveRoom(data);
      upsertBoard(data);
      setScreen('board');

    } catch (error) {
      alert(error.message || 'Backend connection failed');
    } finally {
      setLoading(false);
    }
  };

  const openSavedBoard = async (board) => {
    const token = getToken();
    if (!token) {
      logout();
      return;
    }

    try {
      setLoading(true);
      const response = await fetch(
        `${API_URL}/rooms/${encodeURIComponent(board.room_id)}`,
        { headers: { Authorization: `Bearer ${token}` } },
      );
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.detail || 'Unable to open board');
      }
      setActiveRoom(data);
      setRoomId(data.room_id);
      setScreen('board');
    } catch (error) {
      await loadBoards(token);
      setBoardsError(error.message || 'Unable to open board');
    } finally {
      setLoading(false);
    }
  };

  const deleteSavedBoard = async (board) => {
    if (board.role !== 'owner' || deletingBoardId) return;
    const confirmed = window.confirm(
      `Permanently delete “${board.title}” (${board.room_id})? This also deletes its drawing history, chat, and recordings.`
    );
    if (!confirmed) return;

    const token = getToken();
    if (!token) {
      logout();
      return;
    }

    setDeletingBoardId(board.room_id);
    setBoardMessage('');
    setBoardMessageIsError(false);
    try {
      const response = await fetch(
        `${API_URL}/rooms/${encodeURIComponent(board.room_id)}`,
        {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${token}` },
        },
      );
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.detail || 'Unable to delete board');
      }
      setBoards((previous) => previous.filter((item) => item.room_id !== board.room_id));
      setBoardMessage(`“${board.title}” was deleted.`);
    } catch (error) {
      setBoardMessage(error.message || 'Unable to delete board');
      setBoardMessageIsError(true);
    } finally {
      setDeletingBoardId('');
    }
  };

  const returnToHome = async () => {
    setScreen('home');
    setRoomId('');
    setActiveRoom(null);
    await loadBoards();
  };

  // ========================================
  // ROOM UTILITIES
  // ========================================

  const copyRoomId = async () => {
    try {
      await navigator.clipboard.writeText(roomId);
      alert('Room ID copied!');
    } catch {
      alert('Unable to copy. Please copy the ID manually.');
    }
  };

  // ========================================
  // LANDING PAGE NAVIGATION
  // ========================================

  const focusSignIn = () => {
    document.getElementById('signin-card')?.scrollIntoView({
      behavior: 'smooth',
      block: 'center'
    });

    document.getElementById('email')?.focus({
      preventScroll: true
    });
  };

  const openRegister = () => {
    switchAuthMode('register');
    focusSignIn();
  };

  // ========================================
  // LOADING SCREEN
  // ========================================

  if (checkingAuth) {
    return (
      <div className={`app loading-screen ${darkMode ? 'dark' : ''}`}>
        <div className="loading-mark">I</div>
        <p>Preparing your workspace...</p>
      </div>
    );
  }

  // ========================================
  // WHITEBOARD
  // ========================================

  if (screen === 'board') {
    if (!user || !user.id || !roomId) {
      return (
        <div className={`app ${darkMode ? 'dark' : ''}`}>
          <div className="hero-container">
            <div className="room-card">
              <h2>Unable to open board</h2>
              <p>Please log in and try again.</p>

              <button
                className="primary-btn"
                onClick={() => setScreen(user ? 'home' : 'auth')}
              >
                Go back
              </button>
            </div>
          </div>
        </div>
      );
    }

    return (
      <BoardScreen
        roomId={roomId}
        user={user}
        boardTitle={activeRoom?.title || 'Untitled board'}
        roomRole={activeRoom?.role}
        onTitleSaved={(updatedRoom) => {
          setActiveRoom(updatedRoom);
          upsertBoard(updatedRoom);
        }}
        onBack={returnToHome}
        onLogout={logout}
      />
    );
  }

  // ========================================
  // MAIN APPLICATION
  // ========================================

  return (
    <div className={`app ${darkMode ? 'dark' : ''}`}>

      {/* ==================================
          NAVIGATION
      ================================== */}

      <nav className="navbar">

        <button
          className="brand"
          onClick={() => setScreen(user ? 'home' : 'auth')}
          aria-label="InkFlow home"
        >
          <span className="brand-mark">I</span>
          <span>InkFlow</span>
        </button>

        {screen === 'auth' && (
          <div className="nav-center">
            <a href="#features">Features</a>
            <a href="#preview">How it works</a>
          </div>
        )}

        <div className="nav-actions">

          {user && (
            <span className="nav-user">
              Hi, {user.username}
            </span>
          )}

          <button
            className="theme-toggle"
            onClick={() => setDarkMode(!darkMode)}
            aria-label={darkMode ? 'Switch to light mode' : 'Switch to dark mode'}
            title={darkMode ? 'Switch to light mode' : 'Switch to dark mode'}
          >
            {darkMode ? <MoonIcon /> : <SunIcon />}
          </button>

          {user ? (
            <button
              className="nav-signin"
              onClick={logout}
            >
              Logout
            </button>
          ) : (
            <button
              className="nav-signin"
              onClick={openRegister}
            >
              Get started
            </button>
          )}

        </div>
      </nav>

      {/* ==================================
          PUBLIC LANDING PAGE
      ================================== */}

      {screen === 'auth' && (
        <main className="landing-main">

          {/* HERO + SIGN IN */}

          <section className="landing-hero">

            <div className="hero-left">

              <span className="eyebrow-pill">
                <span className="pill-dot" />
                AI-powered collaborative whiteboard
              </span>

              <h1 className="landing-title">
                Think. Draw.
                <br />
                <span className="title-muted">Collaborate.</span>
              </h1>

              <p className="landing-description">
                Sketch ideas, turn a sentence into a flowchart with AI,
                and work on the same canvas as your team in real time.
              </p>

              <div className="hero-buttons">
                <button
                  type="button"
                  className="primary-btn hero-primary"
                  onClick={openRegister}
                >
                  Create account <ArrowIcon />
                </button>

                <a className="secondary-btn hero-secondary" href="#preview">
                  See how it works
                </a>
              </div>

              <div className="hero-proof">
                <AvatarStack />
                <span>Create a board and invite your team with a Room ID.</span>
              </div>

            </div>

            {/* SIGN IN / REGISTER CARD */}

            <aside className="auth-card" id="signin-card">

              <div className="auth-tabs">
                <button
                  type="button"
                  className={`auth-tab ${authMode === 'login' ? 'is-active' : ''}`}
                  aria-pressed={authMode === 'login'}
                  onClick={() => switchAuthMode('login')}
                  disabled={loading}
                >
                  Sign in
                </button>

                <button
                  type="button"
                  className={`auth-tab ${authMode === 'register' ? 'is-active' : ''}`}
                  aria-pressed={authMode === 'register'}
                  onClick={() => switchAuthMode('register')}
                  disabled={loading}
                >
                  Create account
                </button>
              </div>

              <div>
                <h2 className="auth-title">
                  {authMode === 'login'
                    ? 'Welcome back'
                    : 'Create your account'}
                </h2>

                <p className="auth-sub">
                  {authMode === 'login'
                    ? 'Sign in to continue collaborating.'
                    : 'Join your team and bring ideas to life.'}
                </p>
              </div>

              <form
                onSubmit={handleAuth}
                className="auth-form"
              >

                {authMode === 'register' && (
                  <label className="auth-field">
                    <span>Username</span>

                    <input
                      type="text"
                      name="username"
                      placeholder="Your name"
                      value={authData.username}
                      onChange={handleAuthChange}
                      maxLength={100}
                      required
                      disabled={loading}
                      autoComplete="username"
                    />
                  </label>
                )}

                <label className="auth-field">
                  <span>Email address</span>

                  <input
                    id="email"
                    type="email"
                    name="email"
                    placeholder="you@example.com"
                    value={authData.email}
                    onChange={handleAuthChange}
                    required
                    disabled={loading}
                    autoComplete="email"
                  />
                </label>

                <label className="auth-field">
                  <span>Password</span>

                  <div className="input-wrap">
                    <input
                      id="password"
                      type={showPassword ? 'text' : 'password'}
                      name="password"
                      placeholder="Enter your password"
                      value={authData.password}
                      onChange={handleAuthChange}
                      minLength={8}
                      required
                      disabled={loading}
                      autoComplete={
                        authMode === 'login'
                          ? 'current-password'
                          : 'new-password'
                      }
                    />

                    <button
                      type="button"
                      className="password-toggle"
                      onClick={() => setShowPassword(shown => !shown)}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                    >
                      {showPassword ? 'Hide' : 'Show'}
                    </button>
                  </div>
                </label>

                {authError && (
                  <p className="auth-message auth-message--error" role="alert">
                    {authError}
                  </p>
                )}

                {authNotice && (
                  <p className="auth-message auth-message--notice" role="status">
                    {authNotice}
                  </p>
                )}

                <button
                  type="submit"
                  className="primary-btn auth-submit"
                  disabled={loading}
                >
                  {loading
                    ? 'Please wait...'
                    : authMode === 'login'
                      ? 'Sign in'
                      : 'Create account'}
                </button>

              </form>

              <p className="auth-terms">
                By continuing, you agree to use InkFlow responsibly.
              </p>

            </aside>

          </section>

          {/* AI CANVAS PREVIEW */}

          <section className="landing-section" id="preview">

            <div className="section-head section-head--center">
              <h2>Your canvas, with AI built in.</h2>
              <p>
                Type what you mean. Watch it become a diagram your
                whole team can edit.
              </p>
            </div>

            <LandingCanvas />

          </section>

          {/* FEATURES */}

          <section className="landing-section" id="features">

            <div className="section-head">
              <h2>More than a whiteboard.</h2>
              <p>
                One workspace to turn scattered thoughts into
                shared understanding.
              </p>
            </div>

            <div className="feature-grid">

              <article className="feature-card">
                <div className="feature-visual">
                  <FeatureVisual variant="ai" />
                </div>
                <h3>Ideas, meet AI.</h3>
                <p>
                  Describe an idea and let AI help turn it into a
                  structured flowchart or software architecture diagram.
                </p>
              </article>

              <article className="feature-card">
                <div className="feature-visual">
                  <FeatureVisual variant="team" />
                </div>
                <h3>Think as a team.</h3>
                <p>
                  Join a shared room, draw together, follow live cursors
                  and keep conversations close to the canvas.
                </p>
              </article>

              <article className="feature-card">
                <div className="feature-visual">
                  <FeatureVisual variant="build" />
                </div>
                <h3>Every thought has a place.</h3>
                <p>
                  Sketch, map processes and save your work so your
                  ideas are ready when you return.
                </p>
              </article>

            </div>

          </section>

          {/* FINAL CTA */}

          <section className="landing-section landing-section--last">

            <div className="cta-band">
              <h2>Start your first board in seconds.</h2>
              <p>
                Create an account, open a board and share the Room ID
                with your team.
              </p>

              <div className="cta-band-actions">
                <button
                  type="button"
                  className="btn-light"
                  onClick={openRegister}
                >
                  Create account
                </button>

                <a className="btn-outline-light" href="#preview">
                  See how it works
                </a>
              </div>
            </div>

          </section>

          {/* FOOTER */}

          <footer className="landing-footer">

            <span className="footer-brand">
              <span className="footer-mark">I</span>
              InkFlow
            </span>

            <span>Think freely. Build together.</span>

            <span>
              &copy; {new Date().getFullYear()} InkFlow
            </span>

          </footer>

        </main>
      )}

      {/* ==================================
          EXISTING SIGNED-IN HOME SCREEN
          PRESERVED
      ================================== */}

      {screen === 'home' && (
        <main className="hero-container">

          <section className="hero-card">

            <div className="hero-illustration">
              <Illustration />
            </div>

            <div className="hero-content">

              <p className="eyebrow">
                YOUR CREATIVE SPACE
              </p>

              <h1>
                Ideas are better<br />
                when shared.
              </h1>

              <p className="hero-description">
                Bring your ideas to life. Draw, brainstorm
                and collaborate with your team in real time.
              </p>

              <button
                className="primary-btn"
                onClick={createBoard}
                disabled={loading}
              >
                {loading ? 'Creating...' : 'Create a board →'}
              </button>

              <button
                className="secondary-btn"
                onClick={() => setScreen('join')}
                disabled={loading}
              >
                Join an existing board
              </button>

              <section className="saved-boards" aria-labelledby="saved-boards-title">
                <div className="saved-boards-heading">
                  <h2 id="saved-boards-title">Your boards</h2>
                  {boards.length > 0 && <span>{boards.length} saved</span>}
                </div>

                {boardsLoading && <p className="saved-boards-message">Loading boards…</p>}
                {boardMessage && (
                  <p className={`saved-boards-action-message ${boardMessageIsError ? 'is-error' : ''}`} role={boardMessageIsError ? 'alert' : 'status'}>{boardMessage}</p>
                )}
                {boardsError && (
                  <div className="saved-boards-error" role="alert">
                    <span>{boardsError}</span>
                    <button type="button" className="saved-boards-retry" onClick={() => loadBoards()}>
                      Retry
                    </button>
                  </div>
                )}
                {!boardsLoading && !boardsError && boards.length === 0 && (
                  <p className="saved-boards-message">Your saved boards will appear here.</p>
                )}

                {boards.length > 0 && (
                  <ul className="saved-boards-list">
                    {boards.map((board, index) => (
                      <li key={board.room_id}>
                        <div className="saved-board-row">
                        <button
                          type="button"
                          className="saved-board-button"
                          onClick={() => openSavedBoard(board)}
                          disabled={loading || Boolean(deletingBoardId)}
                        >
                          <span className="saved-board-copy">
                            <strong>{board.title}</strong>
                            <span>{board.room_id} · {formatLastEdited(board.last_edited_at)}</span>
                          </span>
                          {index === 0 && <span className="saved-board-recent">Most recent</span>}
                        </button>
                        {board.role === 'owner' && (
                          <button
                            type="button"
                            className="saved-board-delete"
                            onClick={() => deleteSavedBoard(board)}
                            disabled={Boolean(deletingBoardId)}
                            aria-label={`Delete ${board.title}`}
                          >
                            {deletingBoardId === board.room_id ? 'Deleting…' : 'Delete'}
                          </button>
                        )}
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </section>

            </div>

          </section>

        </main>
      )}

      {/* ==================================
          EXISTING CREATE-ROOM SCREEN
          PRESERVED
      ================================== */}

      {screen === 'create' && (
        <main className="hero-container">

          <section className="room-card">

            <p className="eyebrow">
              INKFLOW WORKSPACE
            </p>

            <h1>Your room is ready!</h1>

            <p>
              Share this unique Room ID with your teammates
              so they can join your workspace.
            </p>

            <div className="room-id-display">
              <h2>{roomId}</h2>
            </div>

            <button
              className="secondary-btn"
              onClick={copyRoomId}
            >
              Copy Room ID
            </button>

            <button
              className="primary-btn"
              onClick={() => setScreen('board')}
            >
              Enter Board →
            </button>

            <button
              className="secondary-btn"
              onClick={() => setScreen('home')}
            >
              Go back
            </button>

          </section>

        </main>
      )}

      {/* ==================================
          EXISTING JOIN-ROOM SCREEN
          PRESERVED
      ================================== */}

      {screen === 'join' && (
        <main className="hero-container">

          <section className="room-card">

            <p className="eyebrow">
              JOIN YOUR TEAM
            </p>

            <h1>Join a board</h1>

            <p>
              Enter the Room ID shared by your teammate.
            </p>

            <input
              type="text"
              placeholder="Enter Room ID"
              value={inputRoom}
              onChange={(e) => setInputRoom(e.target.value)}
              disabled={loading}
            />

            <button
              className="primary-btn"
              onClick={joinBoard}
              disabled={loading}
            >
              {loading ? 'Joining...' : 'Join Board →'}
            </button>

            <button
              className="secondary-btn"
              onClick={() => setScreen('home')}
              disabled={loading}
            >
              Go back
            </button>

          </section>

        </main>
      )}

    </div>
  );
}

export default App;
