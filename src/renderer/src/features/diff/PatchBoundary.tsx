import { Component, type ReactNode } from 'react'

/** Si el componente no interpreta un parche válido, se enseña tal cual, como texto. */
export class PatchBoundary extends Component<{ fallback: ReactNode; resetKey: string; children: ReactNode }, { failed: string | null }> {
  override state: { failed: string | null } = { failed: null }
  static getDerivedStateFromError(): { failed: string | null } { return { failed: 'x' } }
  override componentDidUpdate(previous: { resetKey: string }): void {
    if (previous.resetKey !== this.props.resetKey && this.state.failed) this.setState({ failed: null })
  }
  override render(): ReactNode { return this.state.failed ? this.props.fallback : this.props.children }
}
