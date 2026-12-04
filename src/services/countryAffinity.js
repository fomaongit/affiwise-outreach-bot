export const COUNTRY_PROFILES = {
  US: { name: 'United States', tier: 1, lang: 'en', region: 'na' },
  GB: { name: 'United Kingdom', tier: 1, lang: 'en', region: 'eu' },
  CA: { name: 'Canada', tier: 1, lang: 'en', region: 'na' },
  AU: { name: 'Australia', tier: 1, lang: 'en', region: 'oce' },
  NZ: { name: 'New Zealand', tier: 1, lang: 'en', region: 'oce' },
  IE: { name: 'Ireland', tier: 1, lang: 'en', region: 'eu' },
  DE: { name: 'Germany', tier: 2, lang: 'de', region: 'eu' },
  FR: { name: 'France', tier: 2, lang: 'fr', region: 'eu' },
  NL: { name: 'Netherlands', tier: 2, lang: 'nl', region: 'eu' },
  BE: { name: 'Belgium', tier: 2, lang: 'nl', region: 'eu' },
  AT: { name: 'Austria', tier: 2, lang: 'de', region: 'eu' },
  CH: { name: 'Switzerland', tier: 2, lang: 'de', region: 'eu' },
  SE: { name: 'Sweden', tier: 2, lang: 'sv', region: 'eu' },
  NO: { name: 'Norway', tier: 2, lang: 'no', region: 'eu' },
  DK: { name: 'Denmark', tier: 2, lang: 'da', region: 'eu' },
  FI: { name: 'Finland', tier: 2, lang: 'fi', region: 'eu' },
  ES: { name: 'Spain', tier: 3, lang: 'es', region: 'eu' },
  IT: { name: 'Italy', tier: 3, lang: 'it', region: 'eu' },
  PT: { name: 'Portugal', tier: 3, lang: 'pt', region: 'eu' },
  PL: { name: 'Poland', tier: 3, lang: 'pl', region: 'eu' },
  CZ: { name: 'Czechia', tier: 3, lang: 'cs', region: 'eu' },
  RO: { name: 'Romania', tier: 3, lang: 'ro', region: 'eu' },
  GR: { name: 'Greece', tier: 3, lang: 'el', region: 'eu' },
  HU: { name: 'Hungary', tier: 3, lang: 'hu', region: 'eu' },
  AE: { name: 'United Arab Emirates', tier: 4, lang: 'ar', region: 'me' },
  SA: { name: 'Saudi Arabia', tier: 4, lang: 'ar', region: 'me' },
  IL: { name: 'Israel', tier: 4, lang: 'he', region: 'me' },
  TR: { name: 'Turkey', tier: 4, lang: 'tr', region: 'me' },
  QA: { name: 'Qatar', tier: 4, lang: 'ar', region: 'me' },
  KW: { name: 'Kuwait', tier: 4, lang: 'ar', region: 'me' },
  IN: { name: 'India', tier: 5, lang: 'hi', region: 'as' },
  PH: { name: 'Philippines', tier: 5, lang: 'en', region: 'as' },
  ID: { name: 'Indonesia', tier: 5, lang: 'id', region: 'as' },
  MY: { name: 'Malaysia', tier: 5, lang: 'ms', region: 'as' },
  SG: { name: 'Singapore', tier: 5, lang: 'en', region: 'as' },
  TH: { name: 'Thailand', tier: 5, lang: 'th', region: 'as' },
  VN: { name: 'Vietnam', tier: 5, lang: 'vi', region: 'as' },
  PK: { name: 'Pakistan', tier: 5, lang: 'ur', region: 'as' },
  BD: { name: 'Bangladesh', tier: 5, lang: 'bn', region: 'as' },
  JP: { name: 'Japan', tier: 5, lang: 'ja', region: 'as' },
  KR: { name: 'South Korea', tier: 5, lang: 'ko', region: 'as' },
  HK: { name: 'Hong Kong', tier: 5, lang: 'zh', region: 'as' },
  BR: { name: 'Brazil', tier: 6, lang: 'pt', region: 'latam' },
  MX: { name: 'Mexico', tier: 6, lang: 'es', region: 'latam' },
  AR: { name: 'Argentina', tier: 6, lang: 'es', region: 'latam' },
  CO: { name: 'Colombia', tier: 6, lang: 'es', region: 'latam' },
  CL: { name: 'Chile', tier: 6, lang: 'es', region: 'latam' },
  PE: { name: 'Peru', tier: 6, lang: 'es', region: 'latam' },
  KE: { name: 'Kenya', tier: 7, lang: 'en', region: 'af' },
  NG: { name: 'Nigeria', tier: 7, lang: 'en', region: 'af' },
  ZA: { name: 'South Africa', tier: 7, lang: 'en', region: 'af' },
  GH: { name: 'Ghana', tier: 7, lang: 'en', region: 'af' },
  TZ: { name: 'Tanzania', tier: 7, lang: 'sw', region: 'af' },
  UG: { name: 'Uganda', tier: 7, lang: 'en', region: 'af' },
  EG: { name: 'Egypt', tier: 7, lang: 'ar', region: 'af' },
  MA: { name: 'Morocco', tier: 7, lang: 'ar', region: 'af' },
};

export function profileFor(countryCode) {
  const code = String(countryCode || '').trim().toUpperCase();
  return COUNTRY_PROFILES[code] || { name: code || 'Unknown', tier: 8, lang: 'other', region: 'other' };
}

export function affinityScore(fromCode, toCode) {
  const from = String(fromCode || '').trim().toUpperCase();
  const to = String(toCode || '').trim().toUpperCase();
  if (from === to) return 0;
  const a = profileFor(from);
  const b = profileFor(to);
  let score = Math.abs(a.tier - b.tier) * 2;
  const bothKnown = Boolean(COUNTRY_PROFILES[from] && COUNTRY_PROFILES[to]);
  if (bothKnown) {
    if (a.lang === b.lang) score -= 1;
    if (a.region === b.region) score -= 1;
    if (a.lang === 'en' && b.lang === 'en') score -= 1;
  }
  return score;
}

export function suggestCountries(fromCode, candidates, limit = 5, referencePrice = null) {
  const from = String(fromCode || '').trim().toUpperCase();
  const pool = Array.isArray(candidates) ? candidates.filter((entry) => entry.countryCode !== from) : [];
  const ranked = pool.map((entry) => ({
    ...entry,
    affinity: affinityScore(from, entry.countryCode),
    priceGap: referencePrice == null ? 0 : Math.abs(Number(entry.price || 0) - Number(referencePrice || 0)),
  }));

  ranked.sort((left, right) => {
    if (left.affinity !== right.affinity) return left.affinity - right.affinity;
    if (left.priceGap !== right.priceGap) return left.priceGap - right.priceGap;
    return right.available - left.available;
  });

  return ranked.slice(0, limit).map((entry) => {
    const affinity = affinityScore(from, entry.countryCode);
    const known = Boolean(COUNTRY_PROFILES[from] && COUNTRY_PROFILES[entry.countryCode]);
    const reason = !known ? 'price_closest' : affinity <= 1 ? 'closest_profile' : affinity <= 3 ? 'related_profile' : 'price_closest';
    return {
      countryCode: entry.countryCode,
      name: profileFor(entry.countryCode).name,
      available: entry.available,
      price: entry.price,
      reason,
    };
  });
}
