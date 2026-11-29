// Topview Director (10-05, D-05): components reach the library cover renderer through the bridge (components may not
// import engine/). The import dialog renders the cover in the browser before the upload.
export { renderModelCover } from '../engine/io/modelCover'
export type { ModelCoverOptions, ModelCoverResult } from '../engine/io/modelCover'
