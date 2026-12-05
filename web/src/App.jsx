import React, { useEffect, useRef, useState } from 'react';
import HomePage from './pages/HomePage.jsx';
import PurchasePage from './pages/PurchasePage.jsx';
import AccountsPage from './pages/AccountsPage.jsx';
import ConversationsPage from './pages/ConversationsPage.jsx';
import RepliesPage from './pages/RepliesPage.jsx';
import SettingsPage from './pages/SettingsPage.jsx';
import LeadsPage from './pages/LeadsPage.jsx';
import AdvancePage from './pages/AdvancePage.jsx';
import SlideTabs from './components/SlideTabs.jsx';

const ICONS = {
  home: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M3 12l9-9 9 9" />
      <path d="M5 10v10h14V10" />
    </svg>
  ),
  leads: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
      <circle cx="9" cy="7" r="4" />
      <path d="M23 21v-2a4 4 0 0 0-3-3.87" />
      <path d="M16 3.13a4 4 0 0 1 0 7.75" />
    </svg>
  ),
  conversations: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z" />
    </svg>
  ),
  replies: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
    </svg>
  ),
  accounts: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="2" y="4" width="20" height="16" rx="2" />
      <path d="M2 10h20" />
      <path d="M6 15h4" />
      <circle cx="16" cy="15" r="2" />
    </svg>
  ),
  advance: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M13 2 4 14h7l-1 8 10-13h-7l1-7z" />
    </svg>
  ),
  purchase: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="9" cy="21" r="1" />
      <circle cx="20" cy="21" r="1" />
      <path d="M1 1h4l2.68 13.39a2 2 0 0 0 2 1.61h9.72a2 2 0 0 0 2-1.61L23 6H6" />
    </svg>
  ),
  settings: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
    </svg>
  ),
};

const TABS = [
  { key: 'home', label: 'Dashboard', icon: ICONS.home },
  { key: 'replies', label: 'Replies', icon: ICONS.replies },
  { key: 'conversations', label: 'Conversations', icon: ICONS.conversations },
  { key: 'leads', label: 'Leads', icon: ICONS.leads },
  { key: 'accounts', label: 'Accounts', icon: ICONS.accounts },
  { key: 'purchase', label: 'Purchase', icon: ICONS.purchase },
  { key: 'settings', label: 'Settings', icon: ICONS.settings },
  { key: 'advanced', label: 'Advanced', icon: ICONS.advance },
];

const SUN_ICON = (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <circle cx="12" cy="12" r="4" />
    <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />
  </svg>
);
const MOON_ICON = (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
  </svg>
);

function getInitialTheme() {
  try {
    const saved = localStorage.getItem('affiwise-theme');
    if (saved === 'dark' || saved === 'light') return saved;
  } catch {}
  return 'dark';
}

export default function App() {
  const [tab, setTab] = useState('home');
  const [theme, setTheme] = useState(getInitialTheme);
  const [conversationTarget, setConversationTarget] = useState(null);
  const contentRef = useRef(null);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    try { localStorage.setItem('affiwise-theme', theme); } catch {}
  }, [theme]);

  // Reset scroll position to top whenever the active tab changes.
  useEffect(() => {
    window.scrollTo({ top: 0, behavior: 'smooth' });
    if (contentRef.current) contentRef.current.scrollTop = 0;
  }, [tab]);

  const toggleTheme = () => setTheme((t) => (t === 'dark' ? 'light' : 'dark'));
  const logoFull = theme === 'dark' ? '/logo-full.png' : '/logo-full-light.png';
  const activeTab = TABS.find((t) => t.key === tab);

  function switchTab(key) {
    if (key === tab) {
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
    setConversationTarget(null);
    setTab(key);
  }

  // Deep-link from the Replies tab straight into a specific conversation.
  function openConversation(target) {
    setConversationTarget(target);
    setTab('conversations');
  }

  return (
    <div className="app">
      {/* Desktop sidebar */}
      <aside className="sidebar">
        <div className="sidebar-brand">
          <img src={logoFull} alt="Affiwise" className="brand-logo" />
        </div>
        <div className="sidebar-section-label">Main</div>
        <SlideTabs
          className="sidebar-nav"
          itemClassName="sidebar-item"
          indicatorClassName="slide-indicator nav-indicator"
          items={TABS}
          value={tab}
          onChange={switchTab}
          renderItem={(entry) => (
            <>
              {entry.icon}
              <span>{entry.label}</span>
            </>
          )}
        />
      </aside>

      <div className="main-wrap">
        <header className="topbar">
          <div className="brand">
            <div className="brand-left">
              <img src={logoFull} alt="Affiwise" className="brand-logo" />
            </div>
          </div>
          <div className="topbar-title">{activeTab?.label}</div>
          <button
            className="theme-toggle"
            onClick={toggleTheme}
            aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`}
          >
            {theme === 'dark' ? SUN_ICON : MOON_ICON}
          </button>
        </header>

        <main className="content" ref={contentRef}>
          {tab === 'home' && <HomePage />}
          {tab === 'replies' && <RepliesPage onOpenConversation={openConversation} />}
          {tab === 'conversations' && <ConversationsPage target={conversationTarget} />}
          {tab === 'leads' && <LeadsPage />}
          {tab === 'accounts' && <AccountsPage />}
          {tab === 'advanced' && <AdvancePage />}
          {tab === 'purchase' && <PurchasePage />}
          {tab === 'settings' && <SettingsPage />}
        </main>
      </div>

      {/* Mobile bottom nav */}
      <SlideTabs
        className="bottom-nav"
        itemClassName="nav-item"
        indicatorClassName="slide-indicator nav-indicator"
        items={TABS}
        value={tab}
        onChange={switchTab}
        renderItem={(entry) => (
          <>
            {entry.icon}
            <span className="nav-label">{entry.label}</span>
          </>
        )}
      />
    </div>
  );
}
