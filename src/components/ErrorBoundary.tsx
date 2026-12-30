import React, { Component, ErrorInfo, ReactNode } from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
  error: Error | null;
}

export class ErrorBoundary extends Component<Props, State> {
  public state: State = {
    hasError: false,
    error: null,
  };

  public static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error };
  }

  public componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error('Uncaught error caught by ErrorBoundary:', error, errorInfo);
    try { localStorage.clear(); } catch {}
  }

  public render() {
    if (this.state.hasError) {
      return (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950 p-6 text-center">
          <div className="max-w-md w-full bg-slate-900 border border-slate-800 rounded-3xl p-8 shadow-2xl space-y-6">
            <div
              style={{
                backgroundColor: 'var(--ui-soft, rgba(2, 132, 199, 0.15))',
                color: 'var(--ui-interactive, #38bdf8)',
                borderColor: 'var(--ui-soft-border, rgba(2, 132, 199, 0.35))',
              }}
              className="w-16 h-16 rounded-2xl flex items-center justify-center mx-auto border"
            >
              <svg className="w-8 h-8 animate-spin" fill="none" viewBox="0 0 24 24"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path></svg>
            </div>
            <div className="space-y-2">
              <h2 className="text-xl font-black text-slate-100">
                Achour Navigation Ready
              </h2>
              <p className="text-sm text-slate-400 leading-relaxed">
                Clearing temporary cache and launching fresh navigation interface.
              </p>
            </div>
            <button
              onClick={() => {
                try {
                  localStorage.clear();
                  sessionStorage.clear();
                } catch {}
                window.location.href = "/";
              }}
              style={{ backgroundColor: 'var(--ui-interactive, #0284c7)' }}
              className="w-full min-h-[48px] px-6 rounded-xl hover:opacity-95 text-white font-bold text-sm transition-all shadow-lg flex items-center justify-center gap-2"
            >
              <span>Launch Application</span>
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
