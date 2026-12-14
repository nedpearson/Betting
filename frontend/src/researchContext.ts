// Candidate city routing only: exact resolution station/time must be verified separately.
export function weatherCityForTicker(ticker:unknown):string|null{
 if(typeof ticker!=='string')return null;
 const m=/^KXHIGH(NY|CHI|MIA|LAX)-/.exec(ticker);
 return m?({NY:'nyc',CHI:'chi',MIA:'mia',LAX:'lax'} as Record<string,string>)[m[1]]:null;
}

