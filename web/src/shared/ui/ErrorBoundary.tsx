import { Component, type ReactNode } from 'react';

interface State {
  error: Error | null;
}

/**
 * A page that crashes shows `fallback` instead of a blank screen; moving to another page clears it. Each area
 * brings its own box and its own texts.
 */
export default class ErrorBoundary extends Component<
  { children: ReactNode; fallback: () => ReactNode },
  State
> {
  state: State = { error: null };
  path = typeof location !== 'undefined' ? location.pathname : '';
  static getDerivedStateFromError(error: Error): State {
    return { error };
  }
  componentDidUpdate(_: unknown, prev: State) {
    if (prev.error && this.state.error && location.pathname !== this.path) this.setState({ error: null });
  }
  componentDidCatch() {
    this.path = location.pathname;
  }
  render() {
    return this.state.error ? this.props.fallback() : this.props.children;
  }
}
