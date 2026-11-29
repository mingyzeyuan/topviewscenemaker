// Topview Director: wire types shared by the /state and /revision routes and LocalHostAdapter (types only).

/** One consistent read of a CLI project (`document get`). */
export interface ProjectState { document: unknown, fcurves: unknown, sceneSequence: number, revision: number }

/** Cheap change signal read from `.topview-3d/metadata.json`. */
export interface ProjectRevision { sceneSequence: number, revision: number }

/** An agent value a Studio save replaced; the agent version is kept in project history. */
export interface OverwrittenItem { historyId: string, kind: string, entityId: string, label: string }

/** `project adopt` result as returned by PUT /state. */
export interface AdoptResult {
  adopted: boolean
  operations: number
  sceneSequence: number
  revision: number
  overwritten: OverwrittenItem[]
  externalChanges: number
}

/** PUT /state body; with `base` + `baseSequence` the CLI merges three-way. */
export interface ProjectSavePayload {
  document: unknown
  fcurves: unknown
  base?: { document: unknown, fcurves: unknown }
  baseSequence?: number
}
