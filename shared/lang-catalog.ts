// Every language with an ISO 639-1 code (184; Edison, 14 Dec: "all possible languages in the world", for audio and subtitles), the
// ISO 639-2 code tracks carry (bibliographic, as Matroska and Jellyfin write them: 'fre', 'ger', 'chi'), and a region for the title menu's
// "More" picker (Edison's card, 14 Dec: languages found for the title first, then every other one by region, so nobody scrolls through 180).
// Names: shared/lang-names.ts (kept apart: this file is on the first page load through lang-codes). Generated from ISO 639 (pycountry); pure.

/** 2-letter code followed by its 3-letter (bibliographic) code, for every ISO 639-1 language */
const TWO = 'aaaarababkafafrakakaamamhararaanargasasmavavaaeaveayaymazazebabakbmbambebelbnbenbibisbotibbsbosbrbrebgbulcacatcsczechchacechecuchucvchvkwcorcocoscrcrecyweldadandegerdvdivdzdzoelgreenengeoepoetesteubaqeeewefofaofaperfjfijfifinfrfrefyfryfffulgdglagagleglglggvglvgngrngugujhthathahaushhbshehebhzherhihinhohmohrhrvhuhunhyarmigiboioidoiiiiiiuikuieileiainaidindikipkisiceititajvjavjajpnklkalknkankskaskageokrkaukkkazkmkhmkikikrwkinkykirkvkomkgkonkokorkjkuakukurlolaolalatlvlavlilimlnlinltlitlbltzlulublglugmhmahmlmalmrmarmkmacmgmlgmtmltmnmonmimaomsmaymyburnanaunvnavnrnblndndengndonenepnldutnnnnonbnobnonornynyaocociojojiororiomormososspapanpipliplpolptporpspusququermrohrorumrnrunrurussgsagsasansisinsksloslslvsesmesmsmosnsnasdsndsosomstsotesspasqalbscsrdsrsrpsssswsusunswswasvswetytahtatamtttatteteltgtgktltglththatitirtotontntsntstsotktuktrturtwtwiuguigukukrururduzuzbvevenvivievovolwawlnwowolxhxhoyiyidyoyorzazhazhchizuzul';
/** terminologic 3-letter codes that differ from the bibliographic one ('fra' -> 'fre') */
const TB = 'bodtibcesczecymweldeugerellgreeusbaqfasperfrafrehyearmislicekatgeomkdmacmrimaomsamaymyaburnlddutronrumslkslosqialbzhochi';

const two3 = new Map<string, string>();
const three2 = new Map<string, string>();
for (let i = 0; i + 5 <= TWO.length; i += 5) {
  const a = TWO.slice(i, i + 2);
  const b = TWO.slice(i + 2, i + 5);
  two3.set(a, b);
  three2.set(b, a);
}
const t2b = new Map<string, string>();
for (let i = 0; i + 6 <= TB.length; i += 6) {
  t2b.set(TB.slice(i, i + 3), TB.slice(i + 3, i + 6));
  three2.set(TB.slice(i, i + 3), three2.get(TB.slice(i + 3, i + 6))!);
}

/** the bibliographic 3-letter code of a 2-letter code or a terminologic 3-letter code ('hi' -> 'hin', 'fra' -> 'fre'); undefined if unknown */
export const to3 = (c: string): string | undefined => two3.get(c) ?? t2b.get(c) ?? (three2.has(c) ? c : undefined);
/** the 2-letter code of a 3-letter code ('hin' -> 'hi', 'fra' -> 'fr'); undefined if it has none */
export const to2 = (c: string): string | undefined => three2.get(c) ?? (two3.has(c) ? c : undefined);
/** every 2-letter code */
export const ALL_CODES: string[] = [...two3.keys()];

export interface LangRegion {
  id: string;
  label: string;
  codes: string[];
}
export const LANG_REGIONS: LangRegion[] = [
  { id: 'ew', label: 'Western Europe', codes: 'en fr de es it pt nl sv no nb nn da fi is ga gd cy br eu ca gl oc co lb fo se mt rm wa li fy kw gv sc an'.split(' ') },
  { id: 'ee', label: 'Eastern Europe', codes: 'ab av ba be bs bg cs ce cv el et sh hr hu kv lv lt mk os pl ro ru sk sl sq sr tt uk'.split(' ') },
  { id: 'me', label: 'Middle East', codes: 'ar az fa he hy ka ku ps tr yi'.split(' ') },
  { id: 'af', label: 'Africa', codes: 'aa af ak am bm ee ff ha hz ig kr ki rw kg kj ln lu lg mg nr nd ng ny om rn sg sn so st ss sw ti tn ts tw ve wo xh yo zu'.split(' ') },
  { id: 'sa', label: 'South Asia', codes: 'as bn dv dz gu hi kn ks ml mr ne or pa pi sa si sd ta te ur'.split(' ') },
  { id: 'ea', label: 'East Asia', codes: 'bo ii id jv ja kk km ky ko lo mn ms my su tg tl th tk ug uz vi za zh'.split(' ') },
  { id: 'am', label: 'Americas, Pacific', codes: 'ay bi ch cr fj gn ht ho iu ik kl mh mi na nv oj qu sm ty to'.split(' ') },
  { id: 'ot', label: 'Other', codes: 'ae cu eo io ie ia la vo'.split(' ') },
];
