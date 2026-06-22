import os from "node:os";

function isPrivateIPv4(address) {
  return (
    address.startsWith("10.") ||
    address.startsWith("192.168.") ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(address)
  );
}

export function findLanAddress() {
  const candidates = [];

  for (const [name, addresses] of Object.entries(os.networkInterfaces())) {
    for (const address of addresses ?? []) {
      if (address.family !== "IPv4" || address.internal) {
        continue;
      }

      candidates.push({
        address: address.address,
        preferredInterface: name === "en0",
        privateAddress: isPrivateIPv4(address.address),
      });
    }
  }

  candidates.sort(
    (left, right) =>
      Number(right.preferredInterface) - Number(left.preferredInterface) ||
      Number(right.privateAddress) - Number(left.privateAddress),
  );

  return candidates[0]?.address ?? "127.0.0.1";
}
