// RFC 3339 §§5.6–5.7 and the published IERS leap-second history.
// https://hpiers.obspm.fr/iers/bul/bulc/Leap_Second.dat
const leapDays = new Set([
  '1972-06-30',
  '1972-12-31',
  '1973-12-31',
  '1974-12-31',
  '1975-12-31',
  '1976-12-31',
  '1977-12-31',
  '1978-12-31',
  '1979-12-31',
  '1981-06-30',
  '1982-06-30',
  '1983-06-30',
  '1985-06-30',
  '1987-12-31',
  '1989-12-31',
  '1990-12-31',
  '1992-06-30',
  '1993-06-30',
  '1994-06-30',
  '1995-12-31',
  '1997-06-30',
  '1998-12-31',
  '2005-12-31',
  '2008-12-31',
  '2012-06-30',
  '2015-06-30',
  '2016-12-31',
]);

function date(text: string): boolean {
  if (!/^\d{4}-\d\d-\d\d(?![\s\S])/.test(text)) return false;
  const year = Number(text.slice(0, 4));
  const month = Number(text.slice(5, 7));
  const day = Number(text.slice(8));
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return day >= 1 && day <= (days[month - 1] ?? 0);
}

function dateTime(text: string): boolean {
  const match =
    /^(\d{4}-\d\d-\d\d)t(\d\d):(\d\d):(\d\d)(?:\.\d+)?(?:z|([+-])(\d\d):(\d\d))(?![\s\S])/i.exec(
      text,
    );
  if (!match?.[1] || !date(match[1])) return false;
  const hour = Number(match[2]);
  const minute = Number(match[3]);
  const second = Number(match[4]);
  const deltaHour = Number(match[6] ?? 0);
  const deltaMinute = Number(match[7] ?? 0);
  if (
    hour > 23 ||
    minute > 59 ||
    second > 60 ||
    deltaHour > 23 ||
    deltaMinute > 59
  )
    return false;
  if (second < 60) return true;
  const offset = (deltaHour * 60 + deltaMinute) * (match[5] === '-' ? -1 : 1);
  const utc = new Date(
    Date.parse(match[1] + 'T00:00:00Z') +
      (hour * 60 + minute - offset) * 60_000,
  );
  return (
    utc.getUTCHours() === 23 &&
    utc.getUTCMinutes() === 59 &&
    leapDays.has(utc.toISOString().slice(0, 10))
  );
}

function ipv4(text: string): boolean {
  const octets = text.split('.');
  return (
    octets.length === 4 &&
    octets.every(
      (octet) =>
        /^(?:0|[1-9]\d{0,2})(?![\s\S])/.test(octet) && Number(octet) <= 255,
    )
  );
}

function ipv6(text: string): boolean {
  // At most six four-digit fields, six colons and a dotted IPv4 address.
  if (text.length > 45) return false;
  if (text.includes('.')) {
    const end = text.lastIndexOf(':');
    if (!ipv4(text.slice(end + 1))) return false;
    text = text.slice(0, end + 1) + '0:0';
  }
  const halves = text.split('::');
  if (halves.length > 2) return false;
  const fields = halves.flatMap((half) => (half === '' ? [] : half.split(':')));
  return (
    fields.every((field) => /^[\da-f]{1,4}(?![\s\S])/i.test(field)) &&
    (halves.length === 2 ? fields.length < 8 : fields.length === 8)
  );
}

function email(text: string): boolean {
  const at = text.lastIndexOf('@');
  if (at === -1 || at > 64 || text.length > 254) return false;
  const local = text.slice(0, at);
  const domain = text.slice(at + 1);
  const atom = /^[a-z\d!#$%&'*+/=?^_\x60{|}~-]+(?![\s\S])/i;
  const quoted =
    /^"(?:[\x20-\x21\x23-\x5b\x5d-\x7e]|\\[\x20-\x7e])*"(?![\s\S])/;
  if (!quoted.test(local) && !local.split('.').every((part) => atom.test(part)))
    return false;
  if (domain.startsWith('[') && domain.endsWith(']')) {
    const literal = domain.slice(1, -1);
    return /^ipv6:/i.test(literal) ? ipv6(literal.slice(5)) : ipv4(literal);
  }
  return domain
    .split('.')
    .every((label) =>
      /^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?(?![\s\S])/i.test(label),
    );
}

// RFC 3986 Appendix A. Match generic URI syntax without resolving or
// normalizing it, or applying the special rules of the WHATWG URL parser.
const authorityPattern =
  /^(?:((?:[a-z\d._~!$&'()*+,;=:%-])*)@)?(\[[^\]]*\]|[a-z\d._~!$&'()*+,;=%-]*)(?::\d*)?(?![\s\S])/i;
const schemePattern = /^[a-z][a-z\d+.-]*:/i;
const authorityPrefix = /^\/\/([^/?#]*)/;
const remainderPattern =
  /^[a-z\d._~!$&'()*+,;=:@%/-]*(?:\?[a-z\d._~!$&'()*+,;=:@%/?-]*)?(?:#[a-z\d._~!$&'()*+,;=:@%/?-]*)?(?![\s\S])/i;

function uri(text: string): boolean {
  const scheme = schemePattern.exec(text);
  if (!scheme) return false;
  const hierarchy = text.slice(scheme[0].length);
  // Select the authority boundary once. The authority and path character
  // sets overlap, so a single optional capture can backtrack over every
  // split when a later character is invalid.
  const authority = authorityPrefix.exec(hierarchy);
  if (authority) {
    const host = authorityPattern.exec(authority[1] ?? '')?.[2];
    if (host === undefined) return false;
    if (host.startsWith('[')) {
      const literal = host.slice(1, -1);
      if (
        !ipv6(literal) &&
        !/^v[\da-f]+\.[a-z\d._~!$&'()*+,;=:-]+(?![\s\S])/i.test(literal)
      )
        return false;
    }
  }
  return (
    remainderPattern.test(hierarchy.slice(authority?.[0].length ?? 0)) &&
    !/%(?![\da-f]{2})/i.test(text)
  );
}

export const formats = new Map<string, (text: string) => boolean>([
  ['date-time', dateTime],
  ['date', date],
  ['email', email],
  ['uri', uri],
  [
    'uuid',
    (text) => /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}(?![\s\S])/i.test(text),
  ],
]);
