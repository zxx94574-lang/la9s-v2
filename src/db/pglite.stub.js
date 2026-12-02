// 服务器版构建用的空壳：数据在服务器上，浏览器里不建库，不需要把本地数据库引擎（约 400 KB）打进去。vite.config.js 在 --mode server 时把 @electric-sql/pglite 指到这里
export class PGlite { constructor() { throw new Error('服务器版没有本地数据库'); } static async create() { throw new Error('服务器版没有本地数据库'); } }
export const pgcrypto = {};
