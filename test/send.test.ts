import * as v from "valibot";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { yajlib } from "../src/builder";
import {
  isYajlibError,
  YajlibParseError,
  YajlibRuntimeError,
  YajlibServerError,
} from "../src/errors";
import { BASE, json, mockFetch, text, thrown } from "./shared";

let net: ReturnType<typeof mockFetch>;
beforeEach(() => {
  net = mockFetch();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("request basics", () => {
  it("defaults to GET and returns the JSON body", async () => {
    net.respondWith(() => json({ hello: "world" }));
    const result = await yajlib({ baseUrl: BASE }).send();
    expect(net.last().method).toBe("GET");
    expect(net.last().url).toBe(`${BASE}/`);
    expect(result).toEqual({ hello: "world" });
  });

  it("accepts a URL object as baseUrl", async () => {
    await yajlib({ baseUrl: new URL(`${BASE}/v1`) }).send();
    expect(net.last().url).toBe(`${BASE}/v1`);
  });

  it("joins baseUrl path and pathname", async () => {
    await yajlib({ baseUrl: `${BASE}/v1/`, pathname: "/users/" }).send();
    expect(net.last().url).toBe(`${BASE}/v1/users`);
  });

  it("forwards method and abort signal", async () => {
    const controller = new AbortController();
    await yajlib({
      baseUrl: BASE,
      method: "DELETE",
      signal: controller.signal,
    }).send();
    expect(net.last().method).toBe("DELETE");
    expect(net.last().signal).toBe(controller.signal);
  });
});

describe("route params", () => {
  it("substitutes and encodes", async () => {
    await yajlib({ baseUrl: BASE, pathname: "/u/{id}" }).send({
      params: { id: "a b/c" },
    });
    expect(net.last().url).toBe(`${BASE}/u/a%20b%2Fc`);
  });

  it("accepts numbers and resolves functions", async () => {
    await yajlib({ baseUrl: BASE, pathname: "/u/{id}/p/{pid}" }).send({
      params: { id: 7, pid: () => 9 },
    });
    expect(net.last().url).toBe(`${BASE}/u/7/p/9`);
  });

  // DECISION 6: undefined/null/"" (and functions returning them) count as missing,
  // judged after merging every layer. Throws at send time, never calls fetch.
  it.each([
    ["null", null],
    ["undefined", undefined],
    ["empty string", ""],
    ["function returning null", () => null],
  ])(
    "throws a runtime error naming a missing required param (%s)",
    async (_, id) => {
      const api: any = yajlib({ baseUrl: BASE, pathname: "/u/{id}" });
      const error = await thrown<YajlibRuntimeError>(
        api.send({ params: { id } }),
      );
      expect(error).toBeInstanceOf(YajlibRuntimeError);
      expect(error.message).toContain('Missing required param "id"');
      expect(net.calls).toHaveLength(0);
    },
  );

  it("judges a missing param after all layers are merged", async () => {
    const api: any = yajlib({
      baseUrl: BASE,
      pathname: "/u/{id}",
      params: { id: 1 },
    });
    // an empty child value never overrides the inherited one...
    await api.send({ params: { id: null } });
    expect(net.last().url).toBe(`${BASE}/u/1`);
    // ...but a function returning an empty value clears it (decision 8).
    const error = await thrown<YajlibRuntimeError>(
      api.send({ params: { id: () => null } }),
    );
    expect(error.message).toContain('Missing required param "id"');
  });

  // DECISION 5: `{id?}` is optional anywhere in the path; its segment collapses with its slash.
  it.each([
    ["middle, omitted", "/users/{id?}/posts", {}, "/users/posts"],
    ["middle, given", "/users/{id?}/posts", { id: 5 }, "/users/5/posts"],
    ["trailing, omitted", "/users/{id?}", {}, "/users"],
    ["trailing, given", "/users/{id?}", { id: 5 }, "/users/5"],
    ["leading, omitted", "/{org?}/users", {}, "/users"],
    ["empty string counts as omitted", "/users/{id?}", { id: "" }, "/users"],
    ["null counts as omitted", "/users/{id?}", { id: null }, "/users"],
  ])("optional param: %s", async (_, pathname, params, expected) => {
    await (yajlib({ baseUrl: BASE, pathname }) as any).send({ params });
    expect(net.last().url).toBe(`${BASE}${expected}`);
  });

  it("optional params work through every layer", async () => {
    await (yajlib({ baseUrl: BASE, pathname: "/a/{a?}/b/{b?}" }) as any)
      .extend({ params: { a: 1 } })
      .send();
    expect(net.last().url).toBe(`${BASE}/a/1/b`);
  });

  it("fills params from base config, extend and send, each layer adding keys", async () => {
    const api = yajlib({
      baseUrl: BASE,
      pathname: "/a/{a}/b/{b}/c/{c}",
      params: { a: 1 },
    }).extend({
      params: { b: 2 },
    });
    await api.send({ params: { c: 3 } });
    expect(net.last().url).toBe(`${BASE}/a/1/b/2/c/3`);
  });

  it("supports a pathname contributed by extend()", async () => {
    await yajlib({ baseUrl: `${BASE}/v1`, pathname: "/u" })
      .extend({ pathname: "/{id}", params: { id: 3 } })
      .send();
    expect(net.last().url).toBe(`${BASE}/v1/u/3`);
  });

  it("supports a pathname contributed at send time", async () => {
    await (yajlib({ baseUrl: BASE }) as any).send({
      pathname: "/x/{a}",
      params: { a: 1 },
    });
    expect(net.last().url).toBe(`${BASE}/x/1`);
  });
});

// DECISION 12: the pathname is never decoded. Placeholders in `pathname` are
// substituted as written, substituted values are encoded exactly once, and
// literal escapes anywhere else survive untouched.
describe("pathname encoding", () => {
  it("keeps a literal %2F in the base path", async () => {
    await yajlib({ baseUrl: `${BASE}/files%2Fold`, pathname: "/{id}" }).send({
      params: { id: 1 },
    });
    expect(net.last().url).toBe(`${BASE}/files%2Fold/1`);
  });

  it("does not throw on a stray % in the base path", async () => {
    await yajlib({ baseUrl: `${BASE}/100%`, pathname: "/{id}" }).send({
      params: { id: 1 },
    });
    expect(net.last().url).toBe(`${BASE}/100%/1`);
  });

  it("keeps literal escapes written in the pathname itself", async () => {
    await yajlib({ baseUrl: BASE, pathname: "/a%2Fb/{id}" }).send({
      params: { id: 1 },
    });
    expect(net.last().url).toBe(`${BASE}/a%2Fb/1`);
  });

  it("encodes a substituted value exactly once", async () => {
    await yajlib({ baseUrl: BASE, pathname: "/u/{id}" }).send({
      params: { id: "a%2Fb" },
    });
    expect(net.last().url).toBe(`${BASE}/u/a%252Fb`);
  });

  it("never re-scans a substituted value for placeholders", async () => {
    await (yajlib({ baseUrl: BASE, pathname: "/u/{id}" }) as any).send({
      params: { id: "{other}", other: 5 },
    });
    expect(net.last().url).toBe(`${BASE}/u/%7Bother%7D`);
  });

  // DECISION 13: params are resolved on the `pathname` config only, before it is
  // concatenated with the base URL, so the base path is always taken literally.
  it("never substitutes placeholders found in the baseUrl path", async () => {
    await (yajlib({ baseUrl: `${BASE}/{tenant}`, pathname: "/u" }) as any).send(
      { params: { tenant: 1 } },
    );
    expect(net.last().url).toBe(`${BASE}/%7Btenant%7D/u`);
  });

  it("does not demand params for placeholders in the baseUrl path", async () => {
    await yajlib({ baseUrl: `${BASE}/{tenant}`, pathname: "/u" }).send();
    expect(net.last().url).toBe(`${BASE}/%7Btenant%7D/u`);
  });

  it("keeps literal escapes next to a collapsed optional param", async () => {
    await (yajlib({ baseUrl: BASE, pathname: "/a%2Fb/{id?}/c" }) as any).send({
      params: {},
    });
    expect(net.last().url).toBe(`${BASE}/a%2Fb/c`);
  });
});

describe("clearing inherited values (decision 8)", () => {
  it("a function returning an empty value clears an inherited header", async () => {
    await yajlib({ baseUrl: BASE, headers: { A: "1", B: "1" } }).send({
      headers: { A: () => null },
    });
    expect([net.last().headers.has("A"), net.last().headers.get("B")]).toEqual([
      false,
      "1",
    ]);
  });

  it("a function returning an empty value clears an inherited search key", async () => {
    await yajlib({ baseUrl: BASE, search: { a: 1, b: 2 } }).send({
      search: { a: () => undefined },
    });
    expect(new URL(net.last().url).searchParams.toString()).toBe("b=2");
  });

  it("a plain empty value does not clear (headers and search)", async () => {
    await yajlib({ baseUrl: BASE, headers: { A: "1" }, search: { a: 1 } }).send(
      { headers: { A: "" }, search: { a: null as any } },
    );
    expect(net.last().headers.get("A")).toBe("1");
    expect(new URL(net.last().url).searchParams.toString()).toBe("a=1");
  });

  it("data, method and baseUrl cannot be cleared by an empty child value", async () => {
    const api = yajlib({
      baseUrl: BASE,
      method: "POST",
      data: { keep: true },
    });
    await api.send({ data: undefined, method: undefined, baseUrl: "" });
    expect(net.last().method).toBe("POST");
    expect(net.last().url).toBe(`${BASE}/`);
    expect(net.last().body).toBe('{"keep":true}');
  });
});

describe("search params", () => {
  it("serialises arrays, resolves functions and skips empty values", async () => {
    await yajlib({
      baseUrl: BASE,
      search: {
        a: [1, 2],
        b: () => "z",
        c: "",
        d: null,
        e: undefined,
        f: 0,
        g: false,
      },
    }).send();
    expect(new URL(net.last().url).searchParams.toString()).toBe(
      "a=1&a=2&b=z&f=0&g=false",
    );
  });

  it("merges base, extend and send layers", async () => {
    await yajlib({ baseUrl: BASE, search: { a: 1, b: 1 } })
      .extend({ search: { b: 2, c: 2 } })
      .send({ search: { c: 3, d: 3 } });
    expect(new URL(net.last().url).searchParams.toString()).toBe(
      "a=1&b=2&c=3&d=3",
    );
  });

  it("runs parseSearch and uses its output", async () => {
    await yajlib({
      baseUrl: BASE,
      parseSearch: z.object({ page: z.number().transform((n) => n + 1) }),
    }).send({ search: { page: 1 } });
    expect(net.last().url).toBe(`${BASE}/?page=2`);
  });

  it("applies parser defaults when search is omitted", async () => {
    await yajlib({
      baseUrl: BASE,
      parseSearch: z
        .object({ page: z.number().default(1) })
        .default({ page: 1 }),
    }).send();
    expect(net.last().url).toBe(`${BASE}/?page=1`);
  });

  it("does not add a query for an optional parser given nothing", async () => {
    await yajlib({
      baseUrl: BASE,
      parseSearch: z.object({ q: z.string() }).optional(),
    }).send();
    expect(net.last().url).toBe(`${BASE}/`);
  });

  it("resolves function values before handing them to the parser", async () => {
    // `as any`: send() still demands `search` even though the config supplies it
    // (see "known issues" in types.test-d.ts).
    const api: any = yajlib({
      baseUrl: BASE,
      parseSearch: z.object({ page: z.number() }),
      search: { page: () => 4 },
    });
    await api.send();
    expect(net.last().url).toBe(`${BASE}/?page=4`);
  });

  it("works with a plain function parser", async () => {
    await yajlib({
      baseUrl: BASE,
      parseSearch: (i: { page: number }) => ({ page: String(i.page * 2) }),
    }).send({ search: { page: 5 } });
    expect(net.last().url).toBe(`${BASE}/?page=10`);
  });

  it("throws a search PARSE_ERROR and never calls fetch", async () => {
    const api: any = yajlib({
      baseUrl: BASE,
      parseSearch: z.object({ q: z.string() }),
    });
    const error = await thrown<YajlibParseError>(
      api.send({ search: { q: 1 } }),
    );
    expect(error).toBeInstanceOf(YajlibParseError);
    expect(error.target).toBe("search");
    expect(error.error.issues.length).toBeGreaterThan(0);
    expect(net.calls).toHaveLength(0);
  });

  it("treats missing input as a parse failure when the parser requires it", async () => {
    const api: any = yajlib({
      baseUrl: BASE,
      parseSearch: z.object({ q: z.string() }),
    });
    expect((await thrown<YajlibParseError>(api.send())).target).toBe("search");
  });
});

describe("headers", () => {
  it("resolves functions and skips empty values", async () => {
    await yajlib({
      baseUrl: BASE,
      headers: {
        A: "1",
        B: () => "2",
        C: "",
        D: null,
        E: undefined,
        F: () => null,
      },
    }).send();
    const h = net.last().headers;
    expect([h.get("A"), h.get("B")]).toEqual(["1", "2"]);
    for (const k of ["C", "D", "E", "F"]) expect(h.has(k)).toBe(false);
  });

  it("merges layers, child wins, and an empty child value keeps the parent's", async () => {
    await yajlib({ baseUrl: BASE, headers: { A: "base", B: "base" } })
      .extend({ headers: { B: "ext", C: "ext" } })
      .send({ headers: { C: "send", A: null as any } });
    const h = net.last().headers;
    expect([h.get("A"), h.get("B"), h.get("C")]).toEqual([
      "base",
      "ext",
      "send",
    ]);
  });
});

// Tests tagged DECISION n encode a decided behavior that is not implemented yet.
// They are expected to FAIL (red) until that decision is implemented.
// DECISION 1: send() does no header manipulation. It never sets or deletes
// Content-Type; a user-set header always wins. Middleware will own this later.
describe("request body", () => {
  it("JSON-stringifies plain objects", async () => {
    await yajlib({ baseUrl: BASE, method: "POST" }).send({ data: { a: 1 } });
    expect(net.last().body).toBe('{"a":1}');
  });

  it("does not set Content-Type for JSON bodies", async () => {
    await yajlib({ baseUrl: BASE, method: "POST" }).send({ data: { a: 1 } });
    expect(net.last().headers.has("Content-Type")).toBe(false);
  });

  it("passes strings through untouched", async () => {
    await yajlib({ baseUrl: BASE, method: "POST" }).send({ data: "hi" });
    expect(net.last().body).toBe("hi");
  });

  it("does not set Content-Type for strings", async () => {
    await yajlib({ baseUrl: BASE, method: "POST" }).send({ data: "hi" });
    expect(net.last().headers.has("Content-Type")).toBe(false);
  });

  it("JSON-stringifies arrays", async () => {
    await yajlib({ baseUrl: BASE, method: "POST" }).send({ data: [1, 2] });
    expect(net.last().body).toBe("[1,2]");
  });

  it.each([
    ["number", 5, "5"],
    ["zero", 0, "0"],
    ["true", true, "true"],
    ["false", false, "false"],
  ])("JSON-stringifies %s", async (_, data, expected) => {
    await (yajlib({ baseUrl: BASE, method: "POST" }) as any).send({ data });
    expect(net.last().body).toBe(expected);
  });

  it.each([
    ["undefined", undefined],
    ["null", null],
  ])("sends no body for %s", async (_, data) => {
    await (yajlib({ baseUrl: BASE, method: "POST" }) as any).send({ data });
    expect(net.last().body).toBeUndefined();
  });

  it("passes FormData through untouched", async () => {
    const fd = new FormData();
    await yajlib({ baseUrl: BASE, method: "POST" }).send({ data: fd });
    expect(net.last().body).toBe(fd);
  });

  it.each([
    ["URLSearchParams", () => new URLSearchParams({ a: "1" })],
    ["Blob", () => new Blob(["x"])],
    ["ArrayBuffer", () => new ArrayBuffer(2)],
    ["Uint8Array", () => new Uint8Array([1, 2])],
    ["ReadableStream", () => new ReadableStream()],
  ])("passes %s through untouched", async (_, make) => {
    const data = make();
    await (yajlib({ baseUrl: BASE, method: "POST" }) as any).send({ data });
    expect(net.last().body).toBe(data);
  });

  it("respects an explicit Content-Type", async () => {
    await yajlib({
      baseUrl: BASE,
      method: "PUT",
      headers: { "Content-Type": "application/vnd.x+json" },
    }).send({
      data: { a: 1 },
    });
    expect(net.last().headers.get("Content-Type")).toBe(
      "application/vnd.x+json",
    );
  });

  it("keeps a user-set Content-Type on FormData (the library never deletes it)", async () => {
    const fd = new FormData();
    fd.set("a", "1");
    await yajlib({
      baseUrl: BASE,
      method: "POST",
      headers: { "Content-Type": "x/y" },
    }).send({ data: fd });
    expect(net.last().body).toBe(fd);
    expect(net.last().headers.get("Content-Type")).toBe("x/y");
  });

  it("uses data from config, and lets send() replace it", async () => {
    const api = yajlib({
      baseUrl: BASE,
      method: "POST",
      data: { from: "config" },
    });
    await api.send();
    expect(net.last().body).toBe('{"from":"config"}');
    await api.send({ data: { from: "send" } });
    expect(net.last().body).toBe('{"from":"send"}');
  });

  it("runs parseRequest and sends its output", async () => {
    await yajlib({
      baseUrl: BASE,
      method: "POST",
      parseRequest: z.object({ n: z.string().transform(Number) }),
    }).send({ data: { n: "5" } });
    expect(net.last().body).toBe('{"n":5}');
  });

  it("allows a parser to transform into a non-JSON body", async () => {
    await yajlib({
      baseUrl: BASE,
      method: "POST",
      parseRequest: (s: string) => `<doc>${s}</doc>`,
    }).send({ data: "x" });
    expect(net.last().body).toBe("<doc>x</doc>");
  });

  it("throws a request PARSE_ERROR and never calls fetch", async () => {
    const api: any = yajlib({
      baseUrl: BASE,
      method: "POST",
      parseRequest: z.object({ n: z.number() }),
    });
    const error = await thrown<YajlibParseError>(
      api.send({ data: { n: "x" } }),
    );
    expect(error).toBeInstanceOf(YajlibParseError);
    expect(error.target).toBe("request");
    expect(net.calls).toHaveLength(0);
  });

  it.each(["GET", "HEAD", "OPTIONS"] as const)(
    "logs and drops data on %s",
    async (method) => {
      const log = vi.spyOn(console, "error").mockImplementation(() => {});
      await (yajlib({ baseUrl: BASE, method }) as any).send({ data: { a: 1 } });
      expect(net.last().body).toBeUndefined();
      expect(log).toHaveBeenCalledTimes(1);
      expect(String((log.mock.calls[0]![0] as Error).message)).toContain(
        "do not accept a body",
      );
    },
  );

  it("does not log when a bodyless method has no data", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await yajlib({ baseUrl: BASE }).send();
    expect(log).not.toHaveBeenCalled();
  });
});

describe("responses", () => {
  it("runs parseResponse (schemas of several libraries) and returns its output", async () => {
    net.respondWith(() => json({ n: "5" }));
    const viaZod = await yajlib({
      baseUrl: BASE,
      parseResponse: z.object({ n: z.string().transform(Number) }),
    }).send();
    const viaValibot = await yajlib({
      baseUrl: BASE,
      parseResponse: v.object({ n: v.pipe(v.string(), v.transform(Number)) }),
    }).send();
    expect(viaZod).toEqual({ n: 5 });
    expect(viaValibot).toEqual({ n: 5 });
  });

  it("supports async custom parsers", async () => {
    net.respondWith(() => json({ tag: "a" }));
    const result = await yajlib({
      baseUrl: BASE,
      parseResponse: async (raw: any) => ({
        upper: String(raw.tag).toUpperCase(),
      }),
    }).send();
    expect(result).toEqual({ upper: "A" });
  });

  it("lets extend() and send() override the response parser", async () => {
    net.respondWith(() => json({ n: 1 }));
    const base = yajlib({
      baseUrl: BASE,
      parseResponse: z.object({ n: z.number() }),
    });
    expect(
      await base.extend({ parseResponse: (r: any) => r.n + 1 }).send(),
    ).toBe(2);
    expect(await base.send({ parseResponse: (r: any) => r.n + 2 })).toBe(3);
  });

  it("throws a response PARSE_ERROR when the body does not match", async () => {
    net.respondWith(() => json({ nope: 1 }));
    const api = yajlib({
      baseUrl: BASE,
      parseResponse: z.object({ ok: z.boolean() }),
    });
    const error = await thrown<YajlibParseError>(api.send());
    expect(error).toBeInstanceOf(YajlibParseError);
    expect(error.target).toBe("response");
    expect(error.error.issues.length).toBeGreaterThan(0);
  });

  it("wraps an unreadable 200 body as a runtime error", async () => {
    net.respondWith(() => text("not json"));
    const error = await thrown<YajlibRuntimeError>(
      yajlib({ baseUrl: BASE }).send(),
    );
    expect(error).toBeInstanceOf(YajlibRuntimeError);
    expect(error.cause).toBeInstanceOf(SyntaxError);
  });
});

describe("failures", () => {
  it("throws YajlibServerError with the parsed JSON body", async () => {
    net.respondWith(() => json({ code: "E1" }, 400));
    const error = await thrown<YajlibServerError>(
      yajlib({ baseUrl: BASE }).send(),
    );
    expect(error).toBeInstanceOf(YajlibServerError);
    expect(error.status).toBe(400);
    expect(error.error).toEqual({ code: "E1" });
    expect(error.parseError).toBeUndefined();
  });

  it("keeps non-JSON error bodies as text", async () => {
    net.respondWith(() => text("Bad Gateway", 502));
    const error = await thrown<YajlibServerError>(
      yajlib({ baseUrl: BASE }).send(),
    );
    expect(error.status).toBe(502);
    expect(error.error).toBe("Bad Gateway");
  });

  it("applies parseError and returns its output", async () => {
    net.respondWith(() => json({ code: "E1" }, 400));
    const error = await thrown<YajlibServerError>(
      yajlib({
        baseUrl: BASE,
        parseError: z.object({
          code: z.string().transform((c) => c.toLowerCase()),
        }),
      }).send(),
    );
    expect(error.error).toEqual({ code: "e1" });
    expect(error.parseError).toBeUndefined();
  });

  it("falls back to the raw body and reports parseError when it does not match", async () => {
    net.respondWith(() => json({ code: 5 }, 400));
    const error = await thrown<YajlibServerError>(
      yajlib({
        baseUrl: BASE,
        parseError: z.object({ code: z.string() }),
      }).send(),
    );
    expect(error.error).toEqual({ code: 5 });
    expect(error.parseError?.issues.length).toBeGreaterThan(0);
  });

  // DECISION 11: parseError always runs when configured. It receives the parsed JSON
  // when the body is JSON and the raw text otherwise. `parseError` on the thrown error
  // is set exactly when a parser is configured and the body did not match.
  it("reports parseError when a non-JSON body does not match", async () => {
    net.respondWith(() => text("<html>Bad Gateway</html>", 502));
    const error = await thrown<YajlibServerError>(
      yajlib({
        baseUrl: BASE,
        parseError: z.object({ code: z.string() }),
      }).send(),
    );
    expect(error.status).toBe(502);
    expect(error.error).toBe("<html>Bad Gateway</html>");
    expect(error.parseError?.issues.length).toBeGreaterThan(0);
  });

  it("hands a non-JSON body to parseError as raw text, so a string schema can accept it", async () => {
    net.respondWith(() => text("Bad Gateway", 502));
    const error = await thrown<YajlibServerError>(
      yajlib({
        baseUrl: BASE,
        parseError: z.string().transform((t) => t.toUpperCase()),
      }).send(),
    );
    expect(error.error).toBe("BAD GATEWAY");
    expect(error.parseError).toBeUndefined();
  });

  it("treats an empty error body like any other non-JSON body", async () => {
    net.respondWith(() => text("", 500));
    const error = await thrown<YajlibServerError>(
      yajlib({
        baseUrl: BASE,
        parseError: z.object({ code: z.string() }),
      }).send(),
    );
    expect(error.error).toBe("");
    expect(error.parseError?.issues.length).toBeGreaterThan(0);
  });

  it("leaves parseError unset for a non-JSON body when no parser is configured", async () => {
    net.respondWith(() => text("Bad Gateway", 502));
    const error = await thrown<YajlibServerError>(
      yajlib({ baseUrl: BASE }).send(),
    );
    expect(error.error).toBe("Bad Gateway");
    expect(error.parseError).toBeUndefined();
  });

  it("does not throw for non-2xx when silent, and still parses the body", async () => {
    net.respondWith(() => json({ n: 1 }, 500));
    expect(await yajlib({ baseUrl: BASE, silent: true }).send()).toEqual({
      n: 1,
    });
  });

  it("wraps network failures as YajlibRuntimeError with the cause", async () => {
    const down = new TypeError("network down");
    net.respondWith(() => {
      throw down;
    });
    const error = await thrown<YajlibRuntimeError>(
      yajlib({ baseUrl: BASE }).send(),
    );
    expect(error).toBeInstanceOf(YajlibRuntimeError);
    expect(error.message).toBe("network down");
    expect(error.cause).toBe(down);
  });

  it("only ever throws Yajlib errors", async () => {
    net.respondWith(() => json({}, 500));
    expect(isYajlibError(await thrown(yajlib({ baseUrl: BASE }).send()))).toBe(
      true,
    );
  });

  it("surfaces a custom parser's throw as a PARSE_ERROR with the cause", async () => {
    const boom = new Error("boom");
    const api: any = yajlib({
      baseUrl: BASE,
      parseSearch: () => {
        throw boom;
      },
    });
    const error = await thrown<YajlibParseError>(api.send());
    expect(error.target).toBe("search");
    expect(error.cause).toBe(boom);
    expect(error.error.issues).toEqual([{ message: "boom" }]);
  });
});

// DECISION 2: the whole body of send() sits in the try, so every non-Yajlib
// throw becomes YajlibRuntimeError with the cause preserved.
describe("errors thrown before the request", () => {
  it("wraps a bad baseUrl", async () => {
    const error = await thrown<YajlibRuntimeError>(
      yajlib({ baseUrl: "not a url" }).send(),
    );
    expect(error).toBeInstanceOf(YajlibRuntimeError);
    expect(error.cause).toBeInstanceOf(TypeError);
    expect(net.calls).toHaveLength(0);
  });

  it.each(["header", "search", "param"] as const)(
    "wraps a throwing %s function",
    async (kind) => {
      const boom = new Error("boom");
      const fail = () => {
        throw boom;
      };
      const api: any = yajlib({
        baseUrl: BASE,
        pathname: "/u/{id}",
        params: { id: kind === "param" ? fail : 1 },
        headers: kind === "header" ? { A: fail } : {},
        search: kind === "search" ? { a: fail } : {},
      });
      const error = await thrown<YajlibRuntimeError>(api.send());
      expect(error).toBeInstanceOf(YajlibRuntimeError);
      expect(error.cause).toBe(boom);
      expect(net.calls).toHaveLength(0);
    },
  );
});

describe("builder composition", () => {
  it("exposes the config", () => {
    const config = { baseUrl: BASE, pathname: "/a" } as const;
    expect(yajlib(config).config).toBe(config);
  });

  it("extend() returns a new builder and leaves the parent untouched", async () => {
    const parent = yajlib({ baseUrl: BASE, headers: { A: "1" } });
    const child = parent.extend({ headers: { B: "2" }, method: "POST" });
    expect(child).not.toBe(parent);
    await parent.send();
    expect(net.last().headers.has("B")).toBe(false);
    expect(net.last().method).toBe("GET");
    await child.send();
    expect(net.last().headers.get("B")).toBe("2");
    expect(net.last().method).toBe("POST");
  });

  it("send() config overrides base config without mutating the builder", async () => {
    const api = yajlib({
      baseUrl: BASE,
      method: "GET",
      headers: { A: "base" },
    });
    await api.send({ method: "POST", headers: { A: "send" } });
    expect([net.last().method, net.last().headers.get("A")]).toEqual([
      "POST",
      "send",
    ]);
    await api.send();
    expect([net.last().method, net.last().headers.get("A")]).toEqual([
      "GET",
      "base",
    ]);
  });

  it("chains several extends", async () => {
    await yajlib({ baseUrl: BASE })
      .extend({ pathname: "/v1" })
      .extend({ pathname: "/users" })
      .extend({ pathname: "/{id}", params: { id: 1 } })
      .send();
    expect(net.last().url).toBe(`${BASE}/v1/users/1`);
  });
});

/** Request-parser edge cases (formerly known issues, fixed). */
describe("request parser edge cases", () => {
  it("runs a request parser on omitted data so defaults apply", async () => {
    await yajlib({
      baseUrl: BASE,
      method: "POST",
      parseRequest: z.object({ n: z.number() }).default({ n: 9 }),
    }).send();
    expect(net.last().body).toBe('{"n":9}');
  });

  it("parses falsy-but-valid data such as 0", async () => {
    await yajlib({
      baseUrl: BASE,
      method: "POST",
      parseRequest: z.number().transform((n) => n + 1),
    }).send({ data: 0 });
    // serialisation of numbers is decision 1's business; here we only check the parser ran
    expect(Number(net.last().body)).toBe(1);
  });

  it("reports a missing body as a request PARSE_ERROR when the parser requires one", async () => {
    const api: any = yajlib({
      baseUrl: BASE,
      method: "POST",
      parseRequest: z.object({ n: z.number() }),
    });
    expect((await thrown<YajlibParseError>(api.send())).target).toBe("request");
  });
});
