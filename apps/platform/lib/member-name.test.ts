/**
 * What a team member is called: someone who signs in with LINE can have
 * neither a name nor an email.
 */
import { describe, expect, it } from "vitest";
import {
  compareMembers,
  memberName,
  teamNames,
  type NamedMember,
} from "./member-name";

const member = (
  membership_id: string,
  name: string | null,
  email: string | null,
): NamedMember => ({ membership_id, name, email });

describe("memberName()", () => {
  it("the name, else the email, else null", () => {
    expect(memberName(member("1", "Ploy", "p@shop.test"))).toBe("Ploy");
    expect(memberName(member("1", null, "p@shop.test"))).toBe("p@shop.test");
    expect(memberName(member("1", null, null))).toBeNull();
  });

  it("an empty or blank name or email counts as none", () => {
    expect(memberName(member("1", "", "p@shop.test"))).toBe("p@shop.test");
    expect(memberName(member("1", "  ", "p@shop.test"))).toBe("p@shop.test");
    expect(memberName(member("1", "", ""))).toBeNull();
    expect(memberName(member("1", " ", " "))).toBeNull();
  });
});

describe("compareMembers()", () => {
  const people = [
    member("5", null, null),
    member("4", "", ""),
    member("3", "Som", null),
    member("2", "", "nok@shop.test"),
    member("1", "Anan", "zz@shop.test"),
  ];
  const ids = (list: NamedMember[]) =>
    [...list].sort(compareMembers).map((m) => m.membership_id);

  it("by name, else email, and people with neither last", () => {
    expect(ids(people)).toEqual(["1", "2", "3", "4", "5"]);
  });

  it("Thai names in Thai order, a leading vowel sorted by its consonant", () => {
    const thai = ["ขวัญ", "เก่ง", "Zoe", "กานต์"].map((name) =>
      member(name, name, null),
    );
    expect(ids(thai)).toEqual(["Zoe", "กานต์", "เก่ง", "ขวัญ"]);
  });

  it("the same order however the rows arrive, for equal names too", () => {
    expect(ids([...people].reverse())).toEqual(ids(people));
    const twins = [member("b", "Nok", null), member("a", "Nok", null)];
    expect(ids(twins)).toEqual(["a", "b"]);
    expect(ids([...twins].reverse())).toEqual(["a", "b"]);
  });
});

describe("teamNames()", () => {
  it("the names a database read gives, and whether anyone has none", () => {
    const named = [member("1", " Ploy ", null), member("2", "Som", null)];
    expect(teamNames(named)).toEqual({ names: ["Ploy", "Som"], nameless: false });
    // An email is no name there: the order reads never give one.
    expect(teamNames([...named, member("3", " ", "nok@shop.test")])).toEqual({
      names: ["Ploy", "Som"],
      nameless: true,
    });
  });
});
