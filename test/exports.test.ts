import { describe, expect, expectTypeOf, it } from "vitest";
import type {
  AnyYajlibError,
  InferResponse,
  ParseError,
  ParseFn,
  Parser,
  ParseTarget,
  RequestConfig,
  StandardSchemaV1,
  YajlibBuilder,
} from "../src/index";
import * as lib from "../src/index";

describe("public API surface", () => {
  // DECISION 9: RequestBuilder is no longer a runtime value; yajlib() is the only entry point.
  it("exports exactly these runtime values (anything else is a leak)", () => {
    expect(Object.keys(lib).sort()).toEqual([
      "YajlibError",
      "YajlibParseError",
      "YajlibRuntimeError",
      "YajlibServerError",
      "isYajlibError",
      "yajlib",
    ]);
  });

  it("exports the documented types", () => {
    // Compile-time only: the `import type` above fails `tsc` if any name disappears.
    expectTypeOf<RequestConfig>().toBeObject();
    expectTypeOf<ParseTarget>().toEqualTypeOf<
      "search" | "request" | "response"
    >();
    expectTypeOf<ParseError["issues"]>().toEqualTypeOf<
      ReadonlyArray<StandardSchemaV1.Issue>
    >();
    expectTypeOf<ParseFn<string, number>>().toEqualTypeOf<
      (input: string) => number | Promise<number>
    >();
    expectTypeOf<Parser<string, number>>().toExtend<
      StandardSchemaV1<string, number> | ParseFn<string, number>
    >();
    expectTypeOf<AnyYajlibError["type"]>().toEqualTypeOf<
      "SERVER_ERROR" | "PARSE_ERROR" | "RUNTIME_ERROR"
    >();
  });

  // DECISION 9: `YajlibBuilder<TConfig>` is exported as a type only, derived from
  // what yajlib() returns, so annotations match inferred builders exactly.
  it("exports YajlibBuilder as a type, not a value", () => {
    // @ts-expect-error a type-only export cannot be used as a value
    void lib.YajlibBuilder;
    expect("YajlibBuilder" in lib).toBe(false);
    expect("RequestBuilder" in lib).toBe(false);
  });

  it("YajlibBuilder<TConfig> is the type yajlib() returns", () => {
    const config = { baseUrl: "https://x.test", pathname: "/u/{id}" } as const;
    const api = lib.yajlib(config);
    expectTypeOf(api).toEqualTypeOf<YajlibBuilder<typeof config>>();
    expectTypeOf(api.extend({ params: { id: 1 } })).toExtend<
      YajlibBuilder<any>
    >();

    const accept = (
      _: YajlibBuilder<{ readonly baseUrl: "https://x.test" }>,
    ) => {};
    accept(lib.yajlib({ baseUrl: "https://x.test" }));
  });

  it("lets users derive a builder's response type", () => {
    const api = lib.yajlib({
      baseUrl: "https://x.test",
      parseResponse: (r: unknown) => ({ id: Number(r) }),
    });
    type Response = InferResponse<typeof api.config>["Output"];
    expectTypeOf<Response>().toEqualTypeOf<{ id: number }>();
  });
});
