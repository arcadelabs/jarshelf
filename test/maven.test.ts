import { expect, test } from "vitest";
import { repoPath } from "../src/maven/path";
import { compareVersions } from "../src/maven/version";

// Representative orderings from Apache Maven 3.9.11 ComparableVersionTest (Apache-2.0).
const versions = [
  ["1-alpha2snapshot", "1-alpha2", "1-alpha-123", "1-beta-2", "1-beta123", "1-m2", "1-m11",
    "1-rc", "1-cr2", "1-rc123", "1-SNAPSHOT", "1", "1-sp", "1-sp2", "1-sp123",
    "1-abc", "1-def", "1-pom-1", "1-1-snapshot", "1-1", "1-2", "1-123"],
  ["2.0", "2.0.a", "2-1", "2.0.2", "2.0.123", "2.1.0", "2.1-a", "2.1b", "2.1-c", "2.1-1",
    "2.1.0.1", "2.2", "2.123", "11.a2", "11.a11", "11.b2", "11.b11", "11.m2", "11.m11",
    "11", "11.a", "11b", "11c", "11m"],
];

test("uses Maven qualifier and numeric version order", () => {
  for (const ordered of versions) {
    for (const [index, version] of ordered.entries()) {
      for (const higher of ordered.slice(index + 1)) {
        expect(compareVersions(version, higher), `${version} < ${higher}`).toBeLessThan(0);
        expect(compareVersions(higher, version)).toBeGreaterThan(0);
      }
    }
  }
  for (const equivalent of ["1.0", "1.0.0", "1-0", "1-ga", "1-final", "1-release"]) {
    expect(compareVersions(equivalent, "1")).toBe(0);
  }
  expect(compareVersions("100000000000000000000", "99999999999999999999")).toBeGreaterThan(0);
});

test("decodes a valid key once and enforces segment and path bounds", () => {
  expect(repoPath("/releases/io/fixture/name%2Bthing~extra.jar")?.key)
    .toBe("releases/io/fixture/name+thing~extra.jar");
  expect(repoPath("/releases/io/fixture/")?.directory).toBe(true);
  expect(repoPath("/releases/" + "a".repeat(255))?.item[0]).toHaveLength(255);
  const oversized = Array.from({ length: 5 }, () => "a".repeat(240)).join("/");
  for (const entry of [oversized, "a".repeat(256), "", ".", "..", "%", "%C0", "%C3%A9"]) {
    expect(repoPath("/releases/" + entry + "/fixture.jar")).toBeUndefined();
  }
  for (let octet = 0; octet <= 255; octet++) {
    const character = String.fromCharCode(octet);
    const shouldPass = /^[A-Za-z0-9._+~-]$/.test(character);
    const encoded = octet.toString(16).padStart(2, "0");
    expect(Boolean(repoPath(`/releases/a%${encoded}z/fixture.jar`))).toBe(shouldPass);
  }
});
