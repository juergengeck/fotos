/**
 * Fire TV re-export of the shared range-server core.
 *
 * The pure HTTP/1.1 `206` protocol core (plus the native-module contract the
 * iOS/Android socket glue implements) lives in
 * `@refinio/fotos.core/range-server` so the sender (`fotos.expo`) and the
 * receiver share one implementation. This module only re-exports it so the
 * existing `range-server.test.mjs` harness keeps its relative import.
 */
export * from '@refinio/fotos.core/range-server';
