// Topview Director: start the WSL bridge listener with the Studio server (FND-07).
// Node runtime only, and never during `next build` (Pitfall 7).
export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs' && process.env.NEXT_PHASE !== 'phase-production-build') {
    const { startWslListener } = await import('./src/wslListener')
    startWslListener()
  }
}
