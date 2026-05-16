import { describe, expect, it } from "vitest";

import { listAccountIds, resolveAccount } from "./accounts.js";

describe("listAccountIds", () => {
  it("returns [] when no monday channel config exists", () => {
    expect(listAccountIds({})).toEqual([]);
    expect(listAccountIds({ channels: {} })).toEqual([]);
    expect(listAccountIds({ channels: { monday: undefined } })).toEqual([]);
  });

  it("returns the default account when top-level config is present", () => {
    const cfg = {
      channels: {
        monday: {
          identityMode: "user",
          apiToken: "tok",
          userId: "12345",
        },
      },
    };
    expect(listAccountIds(cfg)).toEqual(["default"]);
  });

  it("returns explicit account ids when configured under accounts", () => {
    const cfg = {
      channels: {
        monday: {
          accounts: {
            primary: {
              identityMode: "user",
              apiToken: "tok-a",
              userId: "12345",
            },
            secondary: {
              identityMode: "bot",
              apiToken: "tok-b",
              botUserId: "99999",
            },
          },
        },
      },
    };
    expect(listAccountIds(cfg).sort()).toEqual(["primary", "secondary"]);
  });

  it("includes both default and named accounts when both exist", () => {
    const cfg = {
      channels: {
        monday: {
          identityMode: "user",
          apiToken: "tok-default",
          userId: "12345",
          accounts: {
            other: {
              identityMode: "bot",
              apiToken: "tok-bot",
              botUserId: "99999",
            },
          },
        },
      },
    };
    const ids = listAccountIds(cfg);
    expect(ids).toContain("default");
    expect(ids).toContain("other");
  });
});

describe("resolveAccount", () => {
  it("returns no-channel-config when monday section is missing", () => {
    const result = resolveAccount({});
    expect(result).toEqual({ ok: false, reason: "no-channel-config" });
  });

  it("returns no-account-config when the requested account isn't configured", () => {
    const cfg = {
      channels: {
        monday: {
          accounts: { primary: { identityMode: "user", apiToken: "t", userId: "1" } },
        },
      },
    };
    const result = resolveAccount(cfg, "nonexistent");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe("no-account-config");
  });

  it("resolves the default account from top-level channel config (user mode)", () => {
    const cfg = {
      channels: {
        monday: {
          identityMode: "user",
          apiToken: "tok-abc",
          userId: "12345",
        },
      },
    };
    const result = resolveAccount(cfg);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.account.accountId).toBe("default");
      expect(result.account.config.identityMode).toBe("user");
      if (result.account.config.identityMode === "user") {
        expect(result.account.config.userId).toBe("12345");
      }
    }
  });

  it("resolves a named account in bot mode", () => {
    const cfg = {
      channels: {
        monday: {
          accounts: {
            ops: {
              identityMode: "bot",
              apiToken: "tok-bot",
              botUserId: "99999",
            },
          },
        },
      },
    };
    const result = resolveAccount(cfg, "ops");
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.account.accountId).toBe("ops");
      expect(result.account.config.identityMode).toBe("bot");
      if (result.account.config.identityMode === "bot") {
        expect(result.account.config.botUserId).toBe("99999");
      }
    }
  });

  it("returns schema-invalid when required fields are missing", () => {
    const cfg = {
      channels: {
        monday: {
          identityMode: "user",
          apiToken: "tok",
          // missing userId
        },
      },
    };
    const result = resolveAccount(cfg);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe("schema-invalid");
      expect(result.detail).toBeTruthy();
    }
  });

  it("returns schema-invalid for unknown identityMode", () => {
    const cfg = {
      channels: {
        monday: {
          identityMode: "admin",
          apiToken: "tok",
          userId: "12345",
        },
      },
    };
    const result = resolveAccount(cfg);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe("schema-invalid");
  });
});
