import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.jsx';
import './styles.css';

class Boundary extends React.Component {
  constructor(p) { super(p); this.state = { err: null }; }
  static getDerivedStateFromError(err) { return { err }; }
  render() {
    if (!this.state.err) return this.props.children;
    return (
      <div style={{ padding: 24, maxWidth: 640, margin: '40px auto' }} className="card card-b">
        <h2>页面出错了</h2>
        <p className="muted small">{String(this.state.err.message || this.state.err)}</p>
        <button type="button" className="btn primary" onClick={() => { location.hash = '#/dashboard'; location.reload(); }}>回到首页</button>
      </div>
    );
  }
}

// 程序文件存在本机（sw.js）；旧网页开着时服务器换了版本、要用的文件没了 → 自己刷新一次
if (typeof window !== 'undefined') {
  if (import.meta.env.VITE_SERVER && 'serviceWorker' in navigator) window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
  window.addEventListener('vite:preloadError', (e) => { try { if (Date.now() - Number(sessionStorage.getItem('la9s.reload') || 0) > 30e3) { sessionStorage.setItem('la9s.reload', String(Date.now())); e.preventDefault(); location.reload(); } } catch { /* 刷不了就照旧报错 */ } });
}

createRoot(document.getElementById('root')).render(<Boundary><App /></Boundary>);
