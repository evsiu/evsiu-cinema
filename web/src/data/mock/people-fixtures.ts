// Mock-mode people (round zk): the shapes a real filmography has, invented. An actor-director, a pure composer, a voice
// actor, someone who is mostly guest spots / cameos / archive footage, and someone with nothing in the library yet.
import type { PersonSeed } from './catalog';

export const FIXTURE_PEOPLE: PersonSeed[] = [
  { id: 'p-idris', name: 'Idris Calloway', knownFor: 'Acting', born: '1968, Kingston', birthday: '1968-09-02', placeOfBirth: 'Kingston, Jamaica', alsoKnownAs: ['Idris C.'], imdbId: 'nm0000101', bio: 'Actor who turned to directing in his forties. He still takes a lead part every other year, writes most of what he directs, and produces the rest. His directed films are small, funny and shot in order.' },
  { id: 'p-lior', name: 'Lior Abramovitz', knownFor: 'Sound', born: '1974, Haifa', birthday: '1974-02-21', placeOfBirth: 'Haifa, Israel', imdbId: 'nm0000102', bio: 'Composer for film and television. Known for sparse piano and bowed-glass scores on slow dramas, and for the theme of Low Tide. Has never appeared on screen.' },
  { id: 'p-bram', name: 'Bram Ostrander', knownFor: 'Acting', born: '1981, Utrecht', birthday: '1981-06-30', placeOfBirth: 'Utrecht, Netherlands', alsoKnownAs: ['B. Ostrander'], imdbId: 'nm0000103', bio: 'Voice actor behind a long list of animated series and films, and the narrator of several nature documentaries. Rarely seen on camera.' },
  { id: 'p-vera', name: 'Vera Lindqvist', knownFor: 'Acting', born: '1949, Gothenburg', birthday: '1949-11-11', placeOfBirth: 'Gothenburg, Sweden', imdbId: 'nm0000104', bio: 'Veteran who has done a bit of everything: two leads, a long run on Prairie Signal, a drawer full of guest spots, cameos, interviews and archive footage.' },
  { id: 'p-quill', name: 'Quill Arkwright', knownFor: 'Acting', born: '1991, Leeds', birthday: '1991-01-19', placeOfBirth: 'Leeds, England', imdbId: 'nm0000105', bio: 'Actor and occasional screenwriter. None of this work is in your library yet.' },
];

/** `eps` is the episode count for a TV credit. `job` makes it a crew credit (department is TMDB-style). */
export interface FixtureCredit { person: string; title: string; role: string; job?: boolean; dept?: string; eps?: number }

const act = (person: string, title: string, role: string, eps?: number): FixtureCredit => ({ person, title, role, eps });
const crew = (person: string, title: string, role: string, dept: string): FixtureCredit => ({ person, title, role, job: true, dept });

export const FIXTURE_CREDITS: FixtureCredit[] = [
  // actor-director
  act('p-idris', 'm-cedar', 'Tomas Rye'), act('p-idris', 'm-basalt', 'Captain Oduya'), act('p-idris', 'm-kestrel', 'Walter Pryce'), act('p-idris', 'm-halcyon', 'Dr. Ames Hollis'),
  act('p-idris', 'm-vector', 'Lead engineer Novak'), act('p-idris', 'm-driftwood', 'Detective Moss'), act('p-idris', 'm-redclay', 'Ezra Cole'), act('p-idris', 'm-polaris', 'The Night Manager'),
  act('p-idris', 'm-saltgrass', 'Sheriff Dunmore'), act('p-idris', 'm-granite', 'Sergeant Abel'), act('p-idris', 'm-overpass', 'Mr. Teague'), act('p-idris', 's-lowtide', 'Harlan Voss', 18),
  act('p-idris', 's-harbor', 'Mayor Pettigrew (guest)', 2),
  crew('p-idris', 'm-sundial', 'Director', 'Directing'), crew('p-idris', 'm-allotment', 'Director', 'Directing'), crew('p-idris', 'm-nadia', 'Director', 'Directing'),
  crew('p-idris', 'm-sundial', 'Writer', 'Writing'), crew('p-idris', 'm-allotment', 'Screenplay', 'Writing'), crew('p-idris', 'm-nadia', 'Executive Producer', 'Production'), crew('p-idris', 'm-fennel', 'Producer', 'Production'),
  // composer
  ...['m-meridian', 'm-glasshouse', 'm-temple', 'm-cedar', 'm-lemon', 'm-bolt', 'm-halcyon', 'm-granite', 'm-polaris', 'm-arithmetic', 'm-lullaby', 'm-vector', 'm-tessellate', 'm-brass', 'm-switchboard', 'm-nadia', 's-lowtide', 's-orbit', 's-afterglow'].map((t) => crew('p-lior', t, 'Original Music Composer', 'Sound')),
  crew('p-lior', 'm-bolt', 'Songs', 'Sound'), crew('p-lior', 'm-riverine', 'Music Supervisor', 'Sound'), crew('p-lior', 'm-weavers', 'Special Thanks', 'Crew'),
  // voice actor
  act('p-bram', 'm-wren', 'Old Weathervane (voice)'), act('p-bram', 'm-pinwheel', 'Captain Pinwheel (voice)'), act('p-bram', 'm-bolt', 'Mr. Gizmo (voice)'), act('p-bram', 's-fernway', 'Principal Dunmore (voice)', 40),
  act('p-bram', 's-tinker', 'Tock (voice)', 26), act('p-bram', 'm-kilowatt', 'Robot Voice (voice)'), act('p-bram', 'm-riverine', 'Narrator'), act('p-bram', 'm-weavers', 'Narrator'), act('p-bram', 's-highcountry', 'Narrator', 6),
  act('p-bram', 'm-cinderwick', 'Gatekeeper'), act('p-bram', 'm-inkwell', 'The Cartographer (voice)'),
  // veteran with guest spots, cameos, self and archive
  act('p-vera', 'm-mosaic', 'Matilda Ferro'), act('p-vera', 'm-starling', 'June Aldous'), act('p-vera', 's-prairie', 'Ada Winslow', 22),
  act('p-vera', 's-lowtide', 'Mrs. Calder (guest)', 1), act('p-vera', 's-neon', 'Regular Customer', 2), act('p-vera', 's-harbor', 'Aunt Ruth', 3), act('p-vera', 's-cobalt', 'Witness', 1), act('p-vera', 's-quartz', 'Landlady', 2),
  act('p-vera', 'm-meridian', 'Passenger (uncredited)'), act('p-vera', 'm-tangram', 'Cameo'), act('p-vera', 'm-lemon', 'Extra'), act('p-vera', 'm-lullaby', 'Woman in Crowd (uncredited)'),
  act('p-vera', 'm-riverine', 'Herself'), act('p-vera', 's-highcountry', 'Self', 3), act('p-vera', 's-saltwater', 'Self - Host', 8), act('p-vera', 'm-weavers', 'Herself (archive footage)'), act('p-vera', 'm-grainfield', 'Self (archive footage)'),
  // nothing in the library
  act('p-quill', 'm-ashfall', 'Deputy Imre'), act('p-quill', 'm-copper', 'Ned Pike'), act('p-quill', 'm-hollow', 'Caller #3'), act('p-quill', 'm-marrow', 'Dr. Ellis'),
  act('p-quill', 's-ceiling', 'Julian Marsh', 10), act('p-quill', 's-cobalt', 'Constable (guest)', 2), act('p-quill', 'm-switchboard', 'Operator'),
  crew('p-quill', 'm-hollow', 'Screenplay', 'Writing'), crew('p-quill', 'm-kilowatt', 'Writer', 'Writing'),
];
