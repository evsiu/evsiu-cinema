// One page's crash must never blank the whole app (a page that read a missing field once left every page black, even after Back). This catches a
// render error inside the page area only: the top bar stays, the page shows a calm note with Try again, and moving to any other
// page starts clean (the boundary is keyed by the route, so Back or a tab press resets it).
import { Component, type ReactNode } from 'react';
import { EmptyState } from './ui';
import { report } from '../app/diag';
import { useSilent } from '../app/reach';

interface Props { children: ReactNode; route: string }
interface State { failed: boolean; tries: number }

/** a page whose script couldn't be fetched because the server is away is not a broken page: it opens once the server is back (app/updateCheck.ts) */
function CrashNote({ again }: { again: () => void }) {
  const silent = useSilent();
  return (
    <EmptyState
      title={silent ? 'Reconnecting to evsiu…' : 'This page hit a problem.'}
      body={silent ? 'Your server isn’t answering yet. This page opens by itself once it does.' : undefined}
      scene="error"
      testId="page-crash"
      primary={{ label: 'Try again', onEnter: again, testId: 'page-crash-retry' }}
    />
  );
}

export class PageBoundary extends Component<Props, State> {
  state: State = { failed: false, tries: 0 };
  static getDerivedStateFromError(): Partial<State> {
    return { failed: true };
  }
  componentDidCatch(error: unknown) {
    try {
      report('page:crash', { route: this.props.route, error: String((error as Error)?.stack ?? error).slice(0, 600) });
    } catch {
      /* logging must never throw here */
    }
  }
  componentDidUpdate(prev: Props) {
    if (prev.route !== this.props.route && this.state.failed) this.setState({ failed: false });
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return <CrashNote again={() => this.setState((s) => ({ failed: false, tries: s.tries + 1 }))} />;
  }
}
