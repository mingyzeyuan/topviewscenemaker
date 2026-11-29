// Topview Director: Director panel layout constants (UI Design Contract, 05-RESEARCH "Layout").
export { DRAG_THRESHOLD_PX, LEFT_W, SNAP_TOLERANCE_PX, TRACK_INSET } from '../timeline/constants'

/** Row heights in px: ruler, cut row, camera lane, character path row, action / dialogue rows, group header. */
export const ROW_HEIGHTS = {
  ruler: 22,
  cut: 36,
  camera: 28,
  path: 24,
  action: 22,
  dialogue: 22,
  group: 24,
} as const
