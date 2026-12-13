/** @param {string} ip */
export function publicIP(ip) {
  if (ip.includes(':')) {
    // Only global unicast, excluding transition mechanisms and documentation ranges.
    try {
      const host = new URL('https://[' + ip + ']/').hostname.slice(1, -1)
      return (
        /^[23][0-9a-f]{3}:/.test(host) &&
        !/^(2001:(:|[0-1]?[0-9a-f]{1,2}:|db8:)|2002:|3fff:[0-9a-f]{0,3}:)/.test(host)
      )
    } catch {
      return false
    }
  }
  const octets = ip.split('.').map(Number)
  const [a, b] = octets
  return (
    octets.length === 4 &&
    octets.every((i) => Number.isInteger(i) && i >= 0 && i <= 255) &&
    a > 0 &&
    a < 224 &&
    a !== 10 &&
    a !== 127 &&
    !(a === 100 && b >= 64 && b <= 127) &&
    !(a === 169 && b === 254) &&
    !(a === 172 && b >= 16 && b <= 31) &&
    !(
      a === 192 &&
      (b === 168 || (b === 0 && [0, 2].includes(octets[2])) || (b === 88 && octets[2] === 99))
    ) &&
    !(a === 198 && ([18, 19].includes(b) || (b === 51 && octets[2] === 100))) &&
    !(a === 203 && b === 0 && octets[2] === 113)
  )
}
