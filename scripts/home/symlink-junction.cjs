// Topview Director: --require preload for the Studio standalone build on Windows without Developer Mode.
// next build (standalone) copies pnpm's symlinked packages with fs.symlink, which needs the symlink privilege
// (EPERM otherwise). Fall back to a junction (directories) or a copy (files), and only on EPERM.
// stage-standalone.mjs flattens everything with realpath afterwards, so absolute junction targets never ship.
const fs = require('fs')
const path = require('path')

const symlink = fs.promises.symlink.bind(fs.promises)
fs.promises.symlink = async (target, linkPath, type) => {
  try {
    return await symlink(target, linkPath, type)
  } catch (error) {
    if (error.code !== 'EPERM') throw error
    const absolute = path.resolve(path.dirname(linkPath), target)
    if ((await fs.promises.stat(absolute)).isDirectory()) return symlink(absolute, linkPath, 'junction')
    return fs.promises.copyFile(absolute, linkPath)
  }
}
