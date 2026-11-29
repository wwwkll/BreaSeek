/**
 * COG-1 entry. The implementation lives in TypeScript sources under `src/`;
 * the running Node runtime strips the types on import, so a linked local
 * bundle needs no build step.
 */
export { apply, Config, inject, name } from './src/plugin.ts'
