// Topview Director: mounts the Director workspace for this session (directorWorkspaceOf; director projects then
// open straight into the Director, 05-02) and installs the Director keyboard hook on the app root.
import { useEffect, useRef, useState } from 'react'
import { useDirectorWorkspace } from '../../bridge/useDirectorWorkspace'
import { useDirectorKeyboard } from './hooks/useDirectorKeyboard'

export function DirectorBoot() {
  const workspace = useDirectorWorkspace()
  const anchorRef = useRef<HTMLSpanElement>(null)
  const [root, setRoot] = useState<HTMLElement | null>(null)

  useEffect(() => {
    setRoot(anchorRef.current?.closest<HTMLElement>('.t3d-root') ?? null)
  }, [])
  useDirectorKeyboard(root, workspace)

  return <span ref={anchorRef} hidden data-director-boot="" />
}
