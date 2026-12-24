import { describe, expect, it } from "vitest";
import { clientAddressKey } from "./client-address";

const key = (value: Record<string, string>) => clientAddressKey(new Headers(value));
const from = (address: string) => key({ "x-nf-client-connection-ip": address });

describe("clientAddressKey", () => {
  it("an IPv4 address is its own key", () => {
    expect(from("203.0.113.7")).toBe("203.0.113.7");
    expect(from(" 203.0.113.7 ")).toBe("203.0.113.7");
    expect(from("::ffff:203.0.113.7")).toBe("203.0.113.7");
  });

  it("an IPv6 address counts by its first 64 bits, however it is written", () => {
    const one = from("2001:db8:1:2:3:4:5:6");
    expect(one).toBe("2001:db8:1:2::/64");
    expect(from("2001:0DB8:0001:0002::1")).toBe(one);
    expect(from("2001:db8:1:2:ffff:ffff:ffff:ffff")).toBe(one);
    expect(from("2001:db8:1:3::1")).not.toBe(one);
    expect(from("::1")).toBe("0:0:0:0::/64");
  });

  it.each(["", "nobody", "1.2.3", "1.2.3.999", "1:2:3", "1::2::3", "1:2:3:4:5:6:7:8:9", "g::1", "12345::1"])(
    "%j can't be read: the one shared key",
    (address) => {
      expect(from(address)).toBe("unknown");
    },
  );

  it("no other header is read", () => {
    expect(key({ "x-forwarded-for": "203.0.113.7", "x-real-ip": "203.0.113.7" })).toBe("unknown");
    expect(
      key({ "x-forwarded-for": "198.51.100.1", "x-nf-client-connection-ip": "203.0.113.7" }),
    ).toBe("203.0.113.7");
  });
});
