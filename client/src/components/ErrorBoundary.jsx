// ErrorBoundary.jsx: catches render errors in child components and shows the message.
import { Component } from 'react';

export default class ErrorBoundary extends Component {
  state = { error: null };

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, errorInfo) {
    console.error('ErrorBoundary caught:', error, errorInfo.componentStack);
  }

  render() {
    if (this.state.error) {
      return (
        <div className="error">
          <h2>Component error</h2>
          <pre>{this.state.error.message}</pre>
          <button className="button" onClick={() => this.setState({ error: null })}>Retry</button>
        </div>
      );
    }
    return this.props.children;
  }
}
