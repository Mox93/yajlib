// Public API. Everything not listed here is internal and free to change.

// Builder
export { yajlib, type YajlibBuilder } from "./builder";

// Errors: classes for `instanceof`, plus a guard that narrows to the union.
export {
  YajlibError,
  YajlibParseError,
  YajlibRuntimeError,
  YajlibServerError,
  isYajlibError,
  type AnyYajlibError,
} from "./errors";

// Types users need to annotate configs, write parsers or derive response types.
export type { InferResponse, RequestConfig } from "./core";
export type { ParseError, ParseFn, ParseTarget, Parser } from "./parser";
export type { StandardSchemaV1 } from "./standard-schema";
