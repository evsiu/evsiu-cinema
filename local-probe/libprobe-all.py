# Edge-case table for search (12/2026). Each case: query + checks run on the first N results.
#  lang: allowed original languages (items with a known language only)   g: genres every item must carry   anyg: one of these genres
#  kind: m/s every item   pref: first 8 items of this kind   y: (from, to) every item's year   inc: titles that must be in the first 60 (recall)
#  exc: titles that must not appear   top: the first result (or top card)   n: how many items precision is measured on (default 20)
C = [
 # --- origins / regional shorthand ---
 dict(q='kdrama', lang=['ko'], g=['Drama'], pref='s', inc=['Crash Landing on You', 'Squid Game', 'Reply 1988', 'Extraordinary Attorney Woo', 'Queen of Tears', 'When Life Gives You Tangerines', 'Itaewon Class']),
 dict(q='k-drama', lang=['ko'], g=['Drama'], pref='s', inc=['Crash Landing on You']),
 dict(q='k drama', lang=['ko'], g=['Drama'], pref='s'),
 dict(q='kdramas', lang=['ko'], g=['Drama'], pref='s'),
 dict(q='korean drama', lang=['ko'], g=['Drama'], inc=['Crash Landing on You']),
 dict(q='korean dramas', lang=['ko'], g=['Drama']),
 dict(q='korien drama', lang=['ko'], g=['Drama']),
 dict(q='korean dramma', lang=['ko'], g=['Drama']),
 dict(q='korean movies', lang=['ko'], kind='m', inc=['Parasite', 'Train to Busan', 'Oldboy', 'The Handmaiden']),
 dict(q='korean shows', lang=['ko'], kind='s', inc=['Squid Game']),
 dict(q='korean thrillers', lang=['ko'], g=['Thriller'], inc=['Parasite', 'Oldboy']),
 dict(q='korean horror', lang=['ko'], g=['Horror'], inc=['Train to Busan']),
 dict(q='korean zombie', lang=['ko'], inc=['Train to Busan', 'All of Us Are Dead']),
 dict(q='kmovies', lang=['ko'], kind='m'),
 dict(q='jdrama', lang=['ja'], g=['Drama'], pref='s'),
 dict(q='japanese movies', lang=['ja'], kind='m', inc=['Godzilla Minus One', 'Seven Samurai']),
 dict(q='japanese anime', lang=['ja'], g=['Animation']),
 dict(q='cdrama', lang=['zh', 'cn'], g=['Drama'], pref='s'),
 dict(q='chinese movies', lang=['zh', 'cn'], kind='m'),
 dict(q='hong kong action', lang=['cn', 'zh'], g=['Action']),
 dict(q='bollywood', lang=['hi'], inc=['3 Idiots', 'Dangal']),
 dict(q='bolywood', lang=['hi']),
 dict(q='bollywood movies', lang=['hi'], kind='m'),
 dict(q='tollywood', lang=['te'], inc=['RRR']),
 dict(q='indian movies', lang=['hi', 'ta', 'te', 'ml', 'kn', 'bn', 'mr', 'pa', 'en'], kind='m', inc=['RRR']),
 dict(q='turkish drama', lang=['tr'], g=['Drama']),
 dict(q='thai drama', lang=['th'], g=['Drama']),
 dict(q='spanish series', lang=['es'], kind='s', inc=['Money Heist', 'Elite']),
 dict(q='spanish movies', lang=['es'], kind='m', inc=["Pan's Labyrinth"]),
 dict(q='mexican movies', lang=['es', 'en'], kind='m'),
 dict(q='telenovelas', lang=['es', 'pt'], kind='s'),
 dict(q='french films', lang=['fr'], kind='m', inc=['The Intouchables']),
 dict(q='german movies', lang=['de'], kind='m', inc=['All Quiet on the Western Front']),
 dict(q='italian movies', lang=['it'], kind='m', inc=['Life Is Beautiful', 'Cinema Paradiso']),
 dict(q='nordic noir', lang=['sv', 'da', 'no', 'nb', 'fi', 'is', 'en'], g=['Crime']),
 dict(q='british comedy', lang=['en'], g=['Comedy'], inc=['Fleabag']),
 dict(q='british crime drama', lang=['en'], g=['Crime', 'Drama']),
 dict(q='australian movies', kind='m', lang=['en']),
 # --- genres, moods, combinations ---
 dict(q='horror comedy', g=['Horror', 'Comedy'], inc=['Shaun of the Dead', 'Zombieland', 'Tucker and Dale vs. Evil']),
 dict(q='horor comedy', g=['Horror', 'Comedy']),
 dict(q='action comedy', g=['Action', 'Comedy'], inc=['Rush Hour', '21 Jump Street']),
 dict(q='romcom', g=['Romance', 'Comedy'], inc=['Crazy Rich Asians']),
 dict(q='romantic comedies', g=['Romance', 'Comedy'], inc=['When Harry Met Sally...']),
 dict(q='sci fi thriller', g=['Sci-Fi', 'Thriller']),
 dict(q='crime drama', g=['Crime', 'Drama']),
 dict(q='animated movies', g=['Animation'], kind='m', inc=['Toy Story', 'Spirited Away']),
 dict(q='documentaries', g=['Documentary']),
 dict(q='documentries', g=['Documentary']),
 dict(q='reality shows', kind='s', g=['Reality']),
 dict(q='war movies', g=['War'], kind='m', inc=['Saving Private Ryan', '1917']),
 dict(q='westerns', g=['Western'], inc=['The Good, the Bad and the Ugly']),
 dict(q='horror shows', kind='s', inc=['The Haunting of Hill House']),
 dict(q='scary movies', g=['Horror'], kind='m'),
 dict(q='feel good movies', anyg=['Comedy', 'Family'], kind='m'),
 dict(q='family movies', g=['Family'], kind='m'),
 dict(q='horror', g=['Horror']),
 dict(q='comedy', g=['Comedy']),
 dict(q='drama', g=['Drama']),
 dict(q='thriller', g=['Thriller']),
 # --- years ---
 dict(q='90s action', g=['Action'], y=(1990, 1999), inc=['Terminator 2: Judgment Day', 'Speed', 'The Matrix']),
 dict(q='80s horror movies', g=['Horror'], kind='m', y=(1980, 1989), inc=['The Shining', 'A Nightmare on Elm Street', 'The Thing']),
 dict(q='2000s romcoms', g=['Romance', 'Comedy'], y=(2000, 2009)),
 dict(q='2023 movies', kind='m', y=(2023, 2023), inc=['Oppenheimer', 'Barbie']),
 dict(q='movies from 2010', kind='m', y=(2010, 2010), inc=['Inception']),
 dict(q='best horror movies', g=['Horror'], kind='m', inc=['The Shining']),
 dict(q='top rated anime', inc=['Fullmetal Alchemist: Brotherhood']),
 dict(q='new korean shows', lang=['ko'], kind='s', y=(2024, 2027)),
 dict(q='90s anime', y=(1990, 1999), inc=['Cowboy Bebop', 'Neon Genesis Evangelion']),
 # --- people ---
 dict(q='tom hanks', top='Tom Hanks', inc=['Forrest Gump', 'Cast Away'], exc=['Oppenheimer', 'Wildwood', 'Spider-Man: Brand New Day']),
 dict(q='tom hanks comedies', g=['Comedy'], inc=['Big', 'Splash']),
 dict(q='movies with leonardo dicaprio', kind='m', inc=['Inception', 'Titanic']),
 dict(q='nolan movies', kind='m', inc=['Inception', 'Interstellar', 'Oppenheimer']),
 dict(q='christopher nolan', inc=['Inception', 'Interstellar']),
 dict(q='jackie chan action movies', g=['Action'], kind='m', inc=['Rush Hour']),
 dict(q='adam sandler comedies', g=['Comedy'], inc=['Happy Gilmore']),
 dict(q='zendaya', inc=['Euphoria', 'Dune']),
 # --- studios, networks, franchises ---
 dict(q='marvel', inc=['Iron Man', 'Black Panther', 'Guardians of the Galaxy'], exc=['The Dark Knight', 'Superman', 'The Boys', 'Man of Steel']),
 dict(q='mcu', inc=['Iron Man', 'The Avengers'], exc=['The Dark Knight', 'Superman']),
 dict(q='marvel movies', kind='m', inc=['Iron Man'], exc=['The Dark Knight']),
 dict(q='dc', inc=['The Dark Knight'], exc=['Iron Man', 'The Avengers']),
 dict(q='a24', inc=['Everything Everywhere All at Once', 'Hereditary', 'Midsommar']),
 dict(q='a24 horror', g=['Horror'], inc=['Hereditary', 'Midsommar', 'Pearl'], exc=['Everything Everywhere All at Once']),
 dict(q='studio ghibli', top3=['Spirited Away', 'My Neighbor Totoro', "Howl's Moving Castle", 'Princess Mononoke'], inc=['Princess Mononoke']),
 dict(q='ghibli', inc=['Spirited Away', 'Princess Mononoke']),
 dict(q='pixar', inc=['Toy Story', 'Up', 'Coco'], exc=['Shrek']),
 dict(q='blumhouse horror', g=['Horror'], inc=['Get Out']),
 dict(q='star wars', inc=['The Mandalorian'], exc=['Raiders of the Lost Ark']),
 dict(q='james bond', inc=['Skyfall', 'GoldenEye']),
 dict(q='007', inc=['Skyfall']),
 dict(q='harry potter', inc=["Harry Potter and the Philosopher's Stone"]),
 dict(q='lotr', inc=['The Lord of the Rings: The Fellowship of the Ring']),
 dict(q='hbo', inc=['The Sopranos']),
 dict(q='netflix korean shows', lang=['ko'], kind='s', inc=['Squid Game']),
 # --- keywords / themes ---
 dict(q='christmas movies', inc=['Elf', 'Home Alone']),
 dict(q='zombie movies', inc=['Train to Busan', '28 Days Later']),
 dict(q='time travel movies', inc=['Back to the Future', 'Looper']),
 dict(q='heist movies', inc=["Ocean's Eleven"]),
 dict(q='anime', inc=["Frieren: Beyond Journey's End", 'One Piece']),
 dict(q='anime movies', kind='m', inc=['Your Name.']),
 # --- plain titles must still win ---
 dict(q='frozen', top='Frozen', tw=['frozen']), dict(q='1917', top='1917'), dict(q='2012', top='2012'), dict(q='war dogs', top='War Dogs'),
 dict(q='family guy', top='Family Guy'), dict(q='the french connection', top='The French Connection'), dict(q='american pie', top='American Pie'),
 dict(q='the dark knight', top='The Dark Knight', inc=['The Dark Knight Rises'], maxup=2000, tw=['dark', 'knight', 'batman']), dict(q='The Dark Knight', top='The Dark Knight', maxup=2000), dict(q='dark knight', top='The Dark Knight'),
 dict(q='the godfather', top='The Godfather', maxup=2000, tw=['godfather']), dict(q='star wars the force awakens', top='Star Wars: The Force Awakens'),
 dict(q='drive', top='Drive'), dict(q='heat', top='Heat', tw=['heat']), dict(q='parasite', top='Parasite'), dict(q='squid game', top='Squid Game'),
 dict(q='money heist', top='Money Heist'), dict(q='la casa de papel', top='Money Heist'), dict(q='amelie', top='Amélie'), dict(q='dark', top='Dark', inc=['Dark']), dict(q='Dark', top='Dark', e='theme-title'), dict(q='crash', top3=['Crash'], e='theme-title'), dict(q='christmas', inc=['Elf'], e='theme-title'), dict(q='zombie', inc=['Train to Busan'], e='theme-title'), dict(q='heist', inc=['Money Heist'], e='theme-title'), dict(q='psycho', top='Psycho', e='theme-title'), dict(q='gravity', top='Gravity', e='theme-title'), dict(q='speed', top='Speed', e='theme-title'), dict(q='cars', top='Cars', e='theme-title'), dict(q='ghost', top3=['Ghost'], e='theme-title'),
 dict(q='the office', top='The Office'), dict(q='oldboy', top='Oldboy', tw=['oldboy', 'old boy']), dict(q='your name', top='Your Name.'), dict(q='crash landing on you', top='Crash Landing on You'),
 dict(q='spirited away', top='Spirited Away'), dict(q='scream', top='Scream', tw=['scream']), dict(q='alien', top='Alien', tw=['alien']),
 dict(q='stranger thigns', top='Stranger Things'), dict(q='hary potter', inc=["Harry Potter and the Philosopher's Stone"]), dict(q='interstelar', top='Interstellar'),
 # --- 10 Dec: Casablanca (one word typed as two, title + year, the star) ---
 dict(q='casablanca', top='Casablanca'), dict(q='casa blanca', top='Casablanca'), dict(q='casablanca 1942', top='Casablanca'),
 dict(q='humphrey bogart', inc=['Casablanca']), dict(q='dune 2021', top='Dune'), dict(q='the matrix 1999', top='The Matrix'), dict(q='heat 1995', top='Heat'),

 # ===== 10 Dec edge-case matrix (Edison: "cover all search edge cases"). topy: year of the top title (+-1). empty: no results is fine =====
 # split / joined words
 dict(q='spider man', top3=['Spider-Man', 'Spider-Man: No Way Home', 'Spider-Man: Into the Spider-Verse', 'Spider-Man: Across the Spider-Verse'], e='split'),
 dict(q='spiderman', top3=['Spider-Man', 'Spider-Man: No Way Home', 'Spider-Man: Into the Spider-Verse', 'Spider-Man: Across the Spider-Verse'], e='split'),
 dict(q='toystory', top='Toy Story', e='split'), dict(q='bat man', top3=['Batman', 'The Batman', 'Batman Begins'], e='split'),
 dict(q='wall e', top='WALL·E', e='split'), dict(q='walle', top='WALL·E', e='split'), dict(q='wall-e', top='WALL·E', e='split'),
 dict(q='x men', top3=['X-Men', 'X-Men: Days of Future Past', 'X-Men: First Class', 'X-Men \'97'], e='split'), dict(q='xmen', top3=['X-Men', 'X-Men: Days of Future Past', 'X-Men: First Class', 'X-Men \'97'], e='split'),
 dict(q='lalaland', top='La La Land', e='split'), dict(q='star trek', inc=['Star Trek'], e='split'), dict(q='startrek', inc=['Star Trek'], e='split'),
 # punctuation
 dict(q='mission impossible', top3=['Mission: Impossible', 'Mission: Impossible - Dead Reckoning Part One', 'Mission: Impossible - The Final Reckoning'], e='punct'),
 dict(q='oceans eleven', top="Ocean's Eleven", e='punct'), dict(q="ocean's eleven", top="Ocean's Eleven", e='punct'), dict(q='mr robot', top='Mr. Robot', e='punct'),
 dict(q='dr strangelove', top='Dr. Strangelove or: How I Learned to Stop Worrying and Love the Bomb', e='punct'), dict(q='se7en', top='Se7en', e='punct'),
 dict(q='mash', top3=['M*A*S*H'], e='punct'), dict(q='schitts creek', top="Schitt's Creek", e='punct'),
 dict(q='greys anatomy', top="Grey's Anatomy", e='punct'), dict(q='marvels agents of shield', top="Marvel's Agents of S.H.I.E.L.D.", e='punct'),
 # accents / diacritics
 dict(q='leon the professional', top='Léon: The Professional', e='accent'), dict(q='pokemon', inc=['Pokémon'], e='accent'), dict(q='shogun', top3=['Shōgun', 'Shogun'], e='accent'),
 dict(q='amelie', top='Amélie', e='accent'), dict(q='Amélie', top='Amélie', e='accent'), dict(q='y tu mama tambien', top='Y Tu Mamá También', e='accent'),
 dict(q='beyonce', top='Beyoncé', e='accent'), dict(q='penelope cruz', top='Penélope Cruz', e='accent'),
 # non-Latin scripts
 dict(q='기생충', top='Parasite', e='script'), dict(q='千と千尋の神隠し', top='Spirited Away', e='script'), dict(q='鬼滅の刃', top='Demon Slayer: Kimetsu no Yaiba', e='script'),
 dict(q='오징어 게임', top='Squid Game', e='script'), dict(q='卧虎藏龙', top='Crouching Tiger, Hidden Dragon', e='script'), dict(q='Бригада', top3=['Brigada', 'The Brigade'], e='script'),
 # original vs English / alternate titles
 dict(q='sen to chihiro no kamikakushi', top='Spirited Away', e='alt'), dict(q='kimi no na wa', top3=['Your Name.'], e='alt'), dict(q='el laberinto del fauno', top="Pan's Labyrinth", e='alt'),
 dict(q='pans labyrinth', top="Pan's Labyrinth", e='alt'), dict(q='live die repeat', top='Edge of Tomorrow', e='alt'), dict(q='harry potter and the sorcerers stone', top="Harry Potter and the Philosopher's Stone", e='alt'),
 dict(q='das boot', top='Das Boot', e='alt'), dict(q='intouchables', top='The Intouchables', e='alt'), dict(q='la haine', top='La Haine', e='alt'),
 # release year mismatch / remakes / same name
 dict(q='the thing 1982', top='The Thing', topy=1982, e='year'), dict(q='the thing 2011', top='The Thing', topy=2011, e='year'), dict(q='dune 1984', top='Dune', topy=1984, e='year'),
 dict(q='dune 2021', top='Dune', topy=2021, e='year'), dict(q='scarface 1983', top='Scarface', topy=1983, e='year'), dict(q='the matrix (1999)', top='The Matrix', e='year'),
 dict(q='the lion king 2019', top='The Lion King', topy=2019, e='year'), dict(q='the lion king', top='The Lion King', topy=1994, e='year'), dict(q='a star is born', inc=['A Star Is Born'], e='year'),
 dict(q='shogun 2024', top3=['Shōgun'], e='year'),
 # sequels / numerals
 dict(q='frozen 2', top='Frozen II', e='num'), dict(q='frozen ii', top='Frozen II', e='num'), dict(q='rocky iv', top='Rocky IV', e='num'), dict(q='rocky 4', top='Rocky IV', e='num'),
 dict(q='the godfather part 2', top='The Godfather Part II', e='num'), dict(q='godfather 2', top='The Godfather Part II', e='num'), dict(q='toy story 3', top='Toy Story 3', e='num'),
 dict(q='shrek 2', top='Shrek 2', e='num'), dict(q='john wick 4', top='John Wick: Chapter 4', e='num'), dict(q='oceans 11', top="Ocean's Eleven", e='num'),
 dict(q='blade runner 2049', top='Blade Runner 2049', e='num'), dict(q='terminator 2', top='Terminator 2: Judgment Day', e='num'), dict(q='inside out two', top='Inside Out 2', e='num'),
 dict(q='star wars episode 4', top='Star Wars', e='num'), dict(q='part two dune', top3=['Dune: Part Two'], e='num'),
 # articles
 dict(q='godfather', top='The Godfather', e='article'), dict(q='matrix', top='The Matrix', e='article'), dict(q='quiet place', top='A Quiet Place', e='article'),
 dict(q='the bear', top='The Bear', e='article'), dict(q='bear', top3=['The Bear'], e='article'), dict(q='an american werewolf in london', top='An American Werewolf in London', e='article'),
 # very short titles
 dict(q='up', top='Up', e='short'), dict(q='it', top='It', e='short'), dict(q='m', top3=['M'], e='short'), dict(q='us', top='Us', e='short'), dict(q='her', top='Her', e='short'),
 dict(q='pi', top3=['Pi'], e='short'), dict(q='x', top3=['X'], e='short'), dict(q='rush', top3=['Rush'], e='short'), dict(q='ted', top='Ted', e='short'), dict(q='e.t.', top='E.T. the Extra-Terrestrial', e='short'), dict(q='et', top3=['E.T. the Extra-Terrestrial'], e='short'),
 # numeric titles
 dict(q='300', top='300', e='numeric'), dict(q='21', top3=['21'], e='numeric'), dict(q='42', top='42', e='numeric'), dict(q='1408', top='1408', e='numeric'), dict(q='9', top3=['9'], e='numeric'),
 dict(q='1984', top3=['1984', 'Nineteen Eighty-Four'], e='numeric'), dict(q='2001 a space odyssey', top='2001: A Space Odyssey', e='numeric'), dict(q='28 days later', top='28 Days Later', e='numeric'),
 dict(q='apollo 13', top='Apollo 13', e='numeric'), dict(q='500 days of summer', top='(500) Days of Summer', e='numeric'), dict(q='12 angry men', top='12 Angry Men', e='numeric'),
 dict(q='3 idiots', top='3 Idiots', e='numeric'), dict(q='10 things i hate about you', top='10 Things I Hate About You', e='numeric'), dict(q='9-1-1', top='9-1-1', e='numeric'), dict(q='24', top3=['24'], e='numeric'),
 # people with common names / name collisions
 dict(q='chris evans', top='Chris Evans', e='person'), dict(q='will smith', top='Will Smith', e='person'), dict(q='tom holland', top='Tom Holland', e='person'), dict(q='michael b jordan', top='Michael B. Jordan', e='person'),
 dict(q='chris pratt', top='Chris Pratt', e='person'), dict(q='zendaya', top='Zendaya', e='person'), dict(q='nolan', inc=['Inception', 'Oppenheimer'], e='person'), dict(q='denzel', inc=['Training Day'], e='person'),
 # franchise vs single title
 dict(q='star wars', inc=['Star Wars', 'The Empire Strikes Back', 'The Mandalorian'], e='franchise'), dict(q='avatar', top='Avatar', inc=['Avatar: The Way of Water', 'Avatar: The Last Airbender'], e='franchise'),
 dict(q='fast and furious', inc=['Fast & Furious', 'Fast X'], e='franchise'), dict(q='lord of the rings', inc=['The Lord of the Rings: The Fellowship of the Ring', 'The Lord of the Rings: The Rings of Power'], e='franchise'),
 dict(q='john wick', top='John Wick', inc=['John Wick: Chapter 4'], e='franchise'), dict(q='the conjuring', top='The Conjuring', inc=['The Conjuring 2', 'The Conjuring: The Devil Made Me Do It'], e='franchise'),
 # typos together with facets
 dict(q='koren thrillers', lang=['ko'], g=['Thriller'], e='typo+facet'), dict(q='horor movies', g=['Horror'], kind='m', e='typo+facet'), dict(q='romantc comedies', g=['Romance', 'Comedy'], e='typo+facet'),
 dict(q='90s acton', g=['Action'], y=(1990, 1999), e='typo+facet'), dict(q='stuido ghibli', inc=['Spirited Away'], e='typo+facet'), dict(q='japanse anime', lang=['ja'], e='typo+facet'),
 dict(q='scifi', anyg=['Science Fiction', 'Sci-Fi & Fantasy', 'Sci-Fi'], e='typo+facet'), dict(q='sci fi', anyg=['Science Fiction', 'Sci-Fi & Fantasy', 'Sci-Fi'], e='typo+facet'), dict(q='rom com', g=['Romance', 'Comedy'], e='typo+facet'),
 # TV vs movie with the same name
 dict(q='fargo', top3=['Fargo'], inc=['Fargo'], e='tvmovie'), dict(q='westworld', top3=['Westworld'], e='tvmovie'), dict(q='the last of us', top='The Last of Us', e='tvmovie'),
 dict(q='twin peaks', top='Twin Peaks', e='tvmovie'), dict(q='fargo show', top='Fargo', kind='s', e='tvmovie'), dict(q='fargo movie', top='Fargo', kind='m', e='tvmovie'),
 # unreleased / not yet out
 dict(q='avengers doomsday', e='unreleased', empty=True), dict(q='the batman part ii', e='unreleased', empty=True),
 # garbage / empty / long / symbols
 dict(q='asdfghjkl', maxup=40, empty=True, e='garbage'), dict(q='zzzzzzzz', maxup=40, empty=True, e='garbage'), dict(q='!!!', maxup=40, empty=True, e='garbage'),
 dict(q='%', empty=True, e='garbage'), dict(q='"; drop table titles; --', maxup=60, empty=True, e='garbage'), dict(q='a', empty=True, e='garbage'), dict(q='🦈', empty=True, e='garbage'),
 dict(q='the lord of the rings the fellowship of the ring extended edition 2001 4k', top3=['The Lord of the Rings: The Fellowship of the Ring'], e='long'),
 dict(q='i want to watch that movie where leonardo dicaprio goes into dreams', inc=['Inception'], e='long'),
 dict(q=' '.join(['star'] * 60), empty=True, e='long'),
 # mid-word while typing (Fire TV keyboard, letter by letter): the title must not drop out one letter short (Edison, 10 Dec: "the offic")
 dict(q='the off', top='The Office', e='typing'), dict(q='the offi', top='The Office', e='typing'), dict(q='the offic', top='The Office', e='typing'), dict(q='the office', top='The Office', e='typing'),
 dict(q='breaking ba', top='Breaking Bad', e='typing'), dict(q='stranger thi', top='Stranger Things', e='typing'), dict(q='game of thro', top='Game of Thrones', e='typing'),
 dict(q='the godfa', top='The Godfather', e='typing'), dict(q='oppenh', top='Oppenheimer', e='typing'), dict(q='interstel', top='Interstellar', e='typing'),
 dict(q='squid ga', top='Squid Game', e='typing'), dict(q='the mandalo', top='The Mandalorian', e='typing'), dict(q='succes', inc=['Succession'], e='typing'),
 dict(q='harry pot', inc=['Harry Potter and the Philosopher\'s Stone'], e='typing'), dict(q='the last of', inc=['The Last of Us'], e='typing'),
]

# Typo cases (10 Dec, Edison: "one or a couple letters off" must still work). top = first result or top card; top3 = among the first three.
T = lambda q, t: dict(q=q, top3=[t] if isinstance(t, str) else t, e='typo')
C += [
 T('breakin bad', 'Breaking Bad'), T('braeking bad', 'Breaking Bad'), T('breaking bda', 'Breaking Bad'), T('brekaing bad', 'Breaking Bad'), T('braking bad', 'Breaking Bad'),
 T('stranger thing', 'Stranger Things'), T('strnger things', 'Stranger Things'), T('stanger things', 'Stranger Things'), T('strangr thngs', 'Stranger Things'),
 T('gam of thrones', 'Game of Thrones'), T('game of throne', 'Game of Thrones'), T('game of thornes', 'Game of Thrones'), T('game of trones', 'Game of Thrones'),
 T('the ofice', 'The Office'), T('teh office', 'The Office'), T('sqiud game', 'Squid Game'), T('squid gam', 'Squid Game'), T('squidgame', 'Squid Game'), T('suqid game', 'Squid Game'),
 T('avatr', 'Avatar'), T('avtar', 'Avatar'), T('incepton', 'Inception'), T('inceptoin', 'Inception'), T('incepshun', 'Inception'), T('intersteller', 'Interstellar'), T('interstelar', 'Interstellar'),
 T('godfathr', 'The Godfather'), T('the godfahter', 'The Godfather'), T('harry poter', ["Harry Potter and the Philosopher's Stone", 'Harry Potter and the Deathly Hallows: Part 2', 'Harry Potter and the Chamber of Secrets', 'Harry Potter and the Prisoner of Azkaban']),
 T('hary poter', ["Harry Potter and the Philosopher's Stone", 'Harry Potter and the Deathly Hallows: Part 2', 'Harry Potter and the Chamber of Secrets', 'Harry Potter and the Prisoner of Azkaban']),
 T('lord of the rigns', ['The Lord of the Rings: The Fellowship of the Ring', 'The Lord of the Rings: The Return of the King', 'The Lord of the Rings: The Two Towers', 'The Lord of the Rings: The Rings of Power']),
 T('spiderman no way hom', 'Spider-Man: No Way Home'), T('spider man no way home', 'Spider-Man: No Way Home'), T('fronzen', 'Frozen'), T('frozzen', 'Frozen'), T('monaa', 'Moana'), T('toy stroy', 'Toy Story'),
 T('the dark night', 'The Dark Knight'), T('dark night', 'The Dark Knight'), T('pulp fiktion', 'Pulp Fiction'), T('fight clb', 'Fight Club'), T('forest gump', 'Forrest Gump'),
 T('shawshank redemtion', 'The Shawshank Redemption'), T('the shawshank', 'The Shawshank Redemption'), T('oppenhimer', 'Oppenheimer'), T('openheimer', 'Oppenheimer'), T('barbei', 'Barbie'),
 T('wednesdy', 'Wednesday'), T('wensday', 'Wednesday'), T('the boyz', 'The Boys'), T('the mandolorian', 'The Mandalorian'), T('succesion', 'Succession'), T('sucession', 'Succession'),
 T('severence', 'Severance'), T('severanse', 'Severance'), T('yelowstone', 'Yellowstone'), T('freinds', 'Friends'), T('seinfield', 'Seinfeld'), T('sienfeld', 'Seinfeld'), T('simpsosn', 'The Simpsons'),
 T('the walkng dead', 'The Walking Dead'), T('walking ded', 'The Walking Dead'), T('titanc', 'Titanic'), T('titanik', 'Titanic'), T('jurrasic park', 'Jurassic Park'), T('jurassic prk', 'Jurassic Park'),
 T('the matirx', 'The Matrix'), T('matix', 'The Matrix'), T('gladiater', 'Gladiator'), T('glaidator', 'Gladiator'), T('avengrs endgame', 'Avengers: Endgame'), T('avengers endgam', 'Avengers: Endgame'),
 T('the lion kng', 'The Lion King'), T('finding nemo', 'Finding Nemo'), T('fiding nemo', 'Finding Nemo'), T('the sopranos', 'The Sopranos'), T('the soprano', 'The Sopranos'), T('sopranos', 'The Sopranos'),
 dict(q='bruce wilis', top='Bruce Willis', e='typo'), dict(q='tom hnaks', top='Tom Hanks', e='typo'), dict(q='leonardo dicaprio', top='Leonardo DiCaprio', e='typo'), dict(q='leonardo di caprio', top='Leonardo DiCaprio', e='typo'), dict(q='leo dicaprio', top='Leonardo DiCaprio', e='typo'),
 dict(q='scarlet johansson', top='Scarlett Johansson', e='typo'), dict(q='scarlett johanson', top='Scarlett Johansson', e='typo'), dict(q='denzel washingtn', top='Denzel Washington', e='typo'), dict(q='keanu reevs', top='Keanu Reeves', e='typo'), dict(q='margot robie', top='Margot Robbie', e='typo'),
 dict(q='christopher nolen', top='Christopher Nolan', e='typo'), dict(q='quintin tarantino', top='Quentin Tarantino', e='typo'), T('studio gibli', 'Spirited Away'),
 # the last word still being typed
 T('breaking ba', 'Breaking Bad'), T('stranger thi', 'Stranger Things'), T('game of thr', 'Game of Thrones'), T('the godfa', 'The Godfather'), T('interste', 'Interstellar'), T('oppenh', 'Oppenheimer'),
 T('squid ga', 'Squid Game'), T('harry pot', ["Harry Potter and the Philosopher's Stone", 'Harry Potter and the Deathly Hallows: Part 2', 'Harry Potter and the Chamber of Secrets', 'Harry Potter and the Prisoner of Azkaban']),
 T('severa', 'Severance'), T('the mandal', 'The Mandalorian'), T('incep', 'Inception'), dict(q='tom han', top='Tom Hanks', e='typo'),
 # dotted, starred and initial titles, with and without typos (Edison 10 Dec: "la confiential")
 T('la confiential', 'L.A. Confidential'), T('la confidential', 'L.A. Confidential'), T('l.a. confidential', 'L.A. Confidential'), T('la confidental', 'L.A. Confidential'),
 T('swat', 'S.W.A.T.'), T('s.w.a.t.', 'S.W.A.T.'), T('ncis', 'NCIS'), T('n.c.i.s.', 'NCIS'), T('csi', 'CSI: Crime Scene Investigation'), T('dr no', 'Dr. No'),
 T('mr and mrs smith', ['Mr. & Mrs. Smith']), T('mr & mrs smith', ['Mr. & Mrs. Smith']), T('st elmos fire', "St. Elmo's Fire"), T('m*a*s*h', 'M*A*S*H'), T('wall e', 'WALL·E'),
 T('agents of shield', "Marvel's Agents of S.H.I.E.L.D."), T('mr robto', 'Mr. Robot'), T('dr strange', 'Doctor Strange'),
 # titles in other languages: original, regional and translated names, accents optional (Edison 10 Dec: "bajo la misma luna")
 T('bajo la misma luna', 'Under the Same Moon'), T('la misma luna', 'Under the Same Moon'), T('el laberinto del fauno', "Pan's Labyrinth"), T('la vita e bella', 'Life Is Beautiful'),
 T('la vita è bella', 'Life Is Beautiful'), T('le fabuleux destin d amelie poulain', 'Amélie'), T('ciudad de dios', 'City of God'), T('cidade de deus', 'City of God'),
 T('das leben der anderen', 'The Lives of Others'), T('y tu mama tambien', 'Y Tu Mamá También'), T('la casa de papel', 'Money Heist'), T('el secreto de sus ojos', 'The Secret in Their Eyes'),
 T('intocable', 'The Intouchables'), T('sen to chihiro no kamikakushi', 'Spirited Away'), T('el viaje de chihiro', 'Spirited Away'), T('la chica del tren', 'The Girl on the Train'),
 T('el padrino', 'The Godfather'), T('lo que el viento se llevo', 'Gone with the Wind'), T('la sirenita', 'The Little Mermaid'), T('el rey leon', 'The Lion King'),
 # Chinese (both scripts), Japanese and Korean typed on the TV keyboard (10 Dec)
 T('红楼梦', ['The Dream of Red Mansions', 'Dream in Red Mansions']), T('紅樓夢', ['Dream of Red Chamber', 'Dream of the Red Chamber']), T('千与千寻', 'Spirited Away'), T('神隱少女', 'Spirited Away'),
 T('となりのトトロ', 'My Neighbor Totoro'), T('ナルト', ['Naruto', 'Naruto Shippūden']), T('기생충', 'Parasite'), T('오징어 게임', 'Squid Game'), T('鬼灭之刃', ['Demon Slayer: Kimetsu no Yaiba', 'Demon Slayer: Kimetsu no Yaiba Infinity Castle']),
 T('進撃の巨人', 'Attack on Titan'), T('すずめの戸締まり', 'Suzume'),
 # a word of a title is not its theme: no theme catalogue, no 20,000 count, no unrelated library titles (Edison 10 Dec, "karate kid")
 dict(q='karate kid', top3=['The Karate Kid', 'Karate Kid: Legends'], inc=['The Karate Kid', 'Cobra Kai'], exc=['Inside Out 2', 'Percy Jackson and the Olympians'], maxup=400, tw=['karate', 'kid', 'cobra'], e='theme-title'),
 dict(q='the karate kid', top='The Karate Kid', exc=['Inside Out 2'], maxup=400, e='theme-title'), dict(q='kids movies', maxup=20000, e='theme-title'),
 dict(q='a christmas carol', top3=['A Christmas Carol'], maxup=600, e='theme-title'), dict(q='zombieland', top='Zombieland', maxup=400, e='theme-title'),
 dict(q='horror express', top='Horror Express', maxup=400, e='theme-title'), dict(q='space jam', top='Space Jam', maxup=400, tw=['space', 'jam'], e='theme-title'),
]

# Round 6 edge cases (10 Dec 2026): studio typos, acronyms, sequels, services, themes by best known, more titles. Group e='r6'.
def R(q, **k): return dict(q=q, e='r6', **k)
C += [
 R('pixr', inc=['Toy Story']), R('dremworks', inc=['Shrek']), R('dreamwork', inc=['Shrek']), R('studio ghbli', inc=['Spirited Away']), R('marvl', inc=['Iron Man']),
 R('the marvels', top='The Marvels'), R('zombies', inc=['Train to Busan']), R('zombie movies', inc=['Train to Busan', 'World War Z']),
 R('anime series', inc=["Frieren: Beyond Journey's End", 'Attack on Titan']), R('netflix', inc=['Stranger Things']), R('hbo max', inc=['The Sopranos']),
 R('x-men', top3=['X-Men']), R('seven', top3=['Se7en']), R('leon', top3=['Léon: The Professional']), R('the office us', top='The Office'), R('office', top3=['The Office']),
 R('friends', top='Friends'), R('lost', top3=['Lost']), R('xmas movies', inc=['Elf', 'Home Alone']), R('halloween movies', inc=['Hocus Pocus']),
 R('tom cruse', top='Tom Cruise'), R('tarantino movies', inc=['Pulp Fiction', 'Django Unchained']), R('dune 2', top='Dune: Part Two'),
 R('avengers endgame', top='Avengers: Endgame'), R('spider-man no way home', top='Spider-Man: No Way Home'), R('the godfather part ii', top='The Godfather Part II'),
 R('home alone', top='Home Alone'), R('romcoms', g=['Romance', 'Comedy'], inc=['Crazy Rich Asians']), R('attack on titan', top='Attack on Titan'),
 R('one piece', top3=['One Piece']), R('naruto', top3=['Naruto']), R('breaking bad', top='Breaking Bad'), R('game of thrones', top='Game of Thrones'),
 R('the boys', top='The Boys'), R('k-drama', inc=['Squid Game', 'Crash Landing on You']), R('pixar movies', inc=['Up', 'Coco']),
 R('lord of the rings', inc=['The Lord of the Rings: The Return of the King']), R('batman', inc=['The Dark Knight']),
 R('twd', top3=['The Walking Dead']), R('himym', top3=['How I Met Your Mother']), R('got', top3=['Game of Thrones']),
 R('stranger things 4', top='Stranger Things'), R('the last of us', top='The Last of Us'), R('inside out 2', top='Inside Out 2'), R('frozen 2', top='Frozen II'),
 R('kpop demon hunters', top='KPop Demon Hunters'), R('spiderverse', top3=['Spider-Man: Across the Spider-Verse', 'Spider-Man: Into the Spider-Verse']),
 R('wicked', top3=['Wicked']), R('superman', inc=['Superman']), R('christopher nolan', top='Christopher Nolan'), R('scorsese', inc=['Goodfellas']),
 R('sci fi movies', inc=['Interstellar']), R('korean thriller', inc=['Parasite']), R('90s comedies', y=(1990, 1999), g=['Comedy']), R('80s horror', y=(1980, 1989), g=['Horror']),
]

# Round 7 edge cases (11 Dec 2026): remakes / same-name titles, punctuation, numerals, foreign titles, people, facets, short titles,
# new 2026 releases, typos. Group e='r7'.
def R(q, **k): return dict(q=q, e='r7', **k)
C += [
 # same name, remakes: the best-known one first
 R('the lion king', top3=['The Lion King']), R('dune', top3=['Dune', 'Dune: Part Two']), R('scarface', top='Scarface'), R('house of cards', top='House of Cards'),
 R('shameless', top='Shameless'), R('the fly', top3=['The Fly']), R('little women', top3=['Little Women']), R('west side story', top3=['West Side Story']),
 R('robocop', top3=['RoboCop']), R('total recall', top3=['Total Recall']), R('beauty and the beast', top3=['Beauty and the Beast']), R('aladdin', top3=['Aladdin']),
 R('the mummy', top3=['The Mummy']), R('ghostbusters', top3=['Ghostbusters']), R('the office', top='The Office'), R('battlestar galactica', top3=['Battlestar Galactica']),
 # punctuation and symbols
 R("schindler's list", top="Schindler's List"), R('schindlers list', top="Schindler's List"), R('ocean’s eleven', top="Ocean's Eleven"),
 R('spider-man: into the spider-verse', top='Spider-Man: Into the Spider-Verse'), R('mission: impossible', top3=['Mission: Impossible']),
 R("grey's anatomy", top="Grey's Anatomy"), R('law & order', top3=['Law & Order']), R('law and order', top3=['Law & Order']),
 R('brooklyn nine-nine', top='Brooklyn Nine-Nine'), R('brooklyn 99', top='Brooklyn Nine-Nine'), R('mr. robot', top='Mr. Robot'), R('doctor who', top='Doctor Who'),
 R('ms. marvel', top='Ms. Marvel'), R('star wars: a new hope', top3=['Star Wars']), R('fast & furious', inc=['Fast & Furious']), R('the good, the bad and the ugly', top='The Good, the Bad and the Ugly'),
 # numerals written either way
 R('seven samurai', top='Seven Samurai'), R('7 samurai', top='Seven Samurai'), R('the 40 year old virgin', top='The 40 Year-Old Virgin'), R('2 fast 2 furious', top='2 Fast 2 Furious'),
 R('fast five', top='Fast Five'), R('fast 5', top='Fast Five'), R('toy story three', top='Toy Story 3'), R('iron man 3', top='Iron Man 3'), R('rocky ii', top='Rocky II'),
 R('13 going on 30', top='13 Going on 30'), R('thirteen going on thirty', top='13 Going on 30'), R('the hunger games catching fire', top='The Hunger Games: Catching Fire'),
 # foreign and alternative titles
 R('money heist', top='Money Heist'), R('la casa de papel', top='Money Heist'), R('amores perros', top='Amores Perros'), R('roma', top3=['Roma']),
 R('crouching tiger hidden dragon', top='Crouching Tiger, Hidden Dragon'), R('the intouchables', top='The Intouchables'), R('narcos', top='Narcos'), R('dark', top3=['Dark']),
 R('parasite', top='Parasite'), R('train to busan', top='Train to Busan'), R('lupin', top3=['Lupin']), R('elite', top3=['Elite']),
 # people
 R('margot robbie', top='Margot Robbie'), R('pedro pascal', top='Pedro Pascal'), R('timothee chalamet', top='Timothée Chalamet'), R('greta gerwig', top='Greta Gerwig'),
 R('denis villeneuve', top='Denis Villeneuve'), R('bong joon ho', top='Bong Joon Ho'), R('hayao miyazaki', top='Hayao Miyazaki'), R('miyazaki', inc=['Spirited Away']),
 R('spielberg', inc=['Jaws', 'Jurassic Park']), R('meryl streep', top='Meryl Streep'), R('brad pit', top='Brad Pitt'), R('jenifer aniston', top='Jennifer Aniston'),
 # facets
 R('french movies', lang=['fr'], kind='m'), R('spanish series', lang=['es'], pref='s'), R('bollywood', lang=['hi']), R('anime movies', inc=['Spirited Away'], kind='m'),
 R('christmas comedies', inc=['Elf']), R('war movies', inc=['Saving Private Ryan'], g=['War']), R('western movies', g=['Western']), R('musicals', inc=['La La Land']),
 R('superhero movies', inc=['Avengers: Endgame']), R('documentaries', g=['Documentary']), R('2010s thrillers', y=(2010, 2019), g=['Thriller']), R('tom hanks movies', inc=['Forrest Gump', 'Cast Away']),
 R('pixar', inc=['Toy Story', 'Up']), R('disney', inc=['The Avengers', 'Avatar', 'Frozen'], win=120), R('marvel', inc=['Avengers: Endgame']), R('dc movies', inc=['The Dark Knight']),
 # short titles
 R('jaws', top='Jaws'), R('big', top3=['Big']), R('elf', top='Elf'), R('saw', top3=['Saw']), R('ran', top3=['Ran']), R('coco', top='Coco'), R('soul', top3=['Soul']),
 R('moon', top3=['Moon']), R('cars', top3=['Cars']), R('heat', top3=['Heat']), R('lost', top3=['Lost']), R('you', top3=['You']),
 # 2026 releases
 R('clayface', top='Clayface'), R('project hail mary', top='Project Hail Mary'), R('the odyssey', top3=['The Odyssey']), R('supergirl', top3=['Supergirl']),
 R('toy story 5', top='Toy Story 5'), R('the mandalorian and grogu', top='The Mandalorian and Grogu'), R('michael', top3=['Michael']),
 # typos
 R('the godfater', top='The Godfather'), R('avengres', inc=['Avengers: Endgame']), R('gaurdians of the galaxy', top='Guardians of the Galaxy'),
 R('pirates of the carribean', inc=["Pirates of the Caribbean: The Curse of the Black Pearl"]), R('the hangover', top='The Hangover'), R('shrek 2', top='Shrek 2'),
 R('lord of the rings two towers', top='The Lord of the Rings: The Two Towers'), R('harry potter chamber of secrets', top='Harry Potter and the Chamber of Secrets'),
]

# Round 8 edge cases (11 Dec 2026): case/spacing, accents, other scripts, years in the query, sequels, kids, networks, decades,
# actor + genre combos, moods, anime, documentaries, single letters/digits, words that are also themes. Group e='r8'.
def R(q, **k): return dict(q=q, e='r8', **k)
C += [
 # case, spacing, accents
 R('BREAKING BAD', top='Breaking Bad'), R('  the   matrix  ', top='The Matrix'), R('StRaNgEr ThInGs', top='Stranger Things'), R('amelie', top='Amélie'),
 R('amélie', top='Amélie'), R('pokemon', inc=['Pokémon']), R('les miserables', top3=['Les Misérables']), R('wall-e', top='WALL·E'), R('walle', top='WALL·E'),
 R('spiderman', inc=['Spider-Man']), R('xmen', inc=['X-Men']), R('x men', inc=['X-Men']), R('antman', inc=['Ant-Man']),
 # other scripts
 R('千と千尋の神隠し', top='Spirited Away'), R('기생충', top='Parasite'), R('オッペンハイマー', top3=['Oppenheimer']), R('la vita è bella', top='Life Is Beautiful'),
 # a year with the title
 R('dune 2021', top='Dune', topy=2021), R('dune 1984', top='Dune', topy=1984), R('the batman 2022', top='The Batman'), R('it 2017', top='It', topy=2017),
 R('scarface 1983', top='Scarface', topy=1983), R('a star is born 2018', top='A Star Is Born', topy=2018), R('godzilla 2014', top='Godzilla', topy=2014),
 # sequels and series order
 R('the dark knight rises', top='The Dark Knight Rises'), R('john wick 4', top='John Wick: Chapter 4'), R('john wick chapter 2', top='John Wick: Chapter 2'),
 R('avengers endgame', top='Avengers: Endgame'), R('endgame', top3=['Avengers: Endgame']), R('infinity war', top3=['Avengers: Infinity War']),
 R('back to the future 2', top='Back to the Future Part II'), R('terminator 2', top='Terminator 2: Judgment Day'), R('alien 3', top3=['Alien³']),
 R('mad max fury road', top='Mad Max: Fury Road'), R('top gun maverick', top='Top Gun: Maverick'), R('star wars', inc=['Star Wars', 'The Empire Strikes Back']),
 # kids and animation
 R('frozen', top='Frozen'), R('moana', top3=['Moana']), R('bluey', top='Bluey'), R('peppa pig', top='Peppa Pig'), R('paw patrol', top3=['PAW Patrol']),
 R('kids movies', anyg=['Family', 'Animation']), R('cartoons', anyg=['Animation']), R('studio ghibli', inc=['Spirited Away', 'My Neighbor Totoro']),
 # networks and services
 R('hbo shows', inc=['Game of Thrones']), R('netflix', inc=['Stranger Things']), R('apple tv', inc=['Severance', 'Ted Lasso']), R('amc', inc=['Breaking Bad']),
 R('bbc', inc=['Sherlock']), R('hulu', inc=['The Bear'], win=120),
 # decades and years
 R('80s movies', y=(1980, 1989), kind='m'), R('90s sitcoms', y=(1990, 1999), g=['Comedy'], kind='s'), R('2024 movies', y=(2024, 2024), kind='m'),
 R('70s horror', y=(1970, 1979), g=['Horror']), R('1999', inc=['1999']), R('movies from 2000', y=(2000, 2000)),
 # people + genre
 R('jim carrey comedies', inc=['The Mask', 'Ace Ventura: Pet Detective']), R('leonardo dicaprio', top='Leonardo DiCaprio'), R('christopher nolan', inc=['Inception', 'Interstellar']),
 R('quentin tarantino', inc=['Pulp Fiction']), R('keanu reeves action', inc=['John Wick', 'The Matrix']), R('zendaya', top='Zendaya'), R('the rock', top='The Rock'),
 # moods and genres
 R('feel good movies', anyg=['Comedy', 'Family', 'Romance', 'Animation', 'Music', 'Drama']), R('scary movies', g=['Horror']), R('romantic comedies', g=['Romance', 'Comedy']),
 R('sci fi', anyg=['Science Fiction', 'Sci-Fi & Fantasy', 'Sci-Fi']), R('scifi shows', kind='s'), R('true crime', inc=['Making a Murderer']), R('heist movies', inc=["Ocean's Eleven"]),
 R('space movies', inc=['Interstellar', 'Gravity']), R('time travel', inc=['Back to the Future']), R('zombie', inc=['Train to Busan']), R('vampire', inc=['Twilight']),
 # anime
 R('attack on titan', top='Attack on Titan'), R('one piece', top3=['One Piece']), R('naruto', top3=['Naruto']), R('demon slayer', top3=['Demon Slayer: Kimetsu no Yaiba']),
 R('jujutsu kaisen', top='Jujutsu Kaisen'), R('your name', top='Your Name.'), R('anime', anyg=['Animation']),
 # documentaries and reality
 R('planet earth', top3=['Planet Earth']), R('free solo', top='Free Solo'), R('survivor', top3=['Survivor']), R('the great british bake off', top3=['The Great British Bake Off']),
 # very short
 R('up', top='Up'), R('it', top3=['It']), R('m', empty=True), R('9', empty=True), R('us', top3=['Us']), R('her', top3=['Her']), R('pi', top3=['Pi']),
 # words that are also themes / genres
 R('alien', top='Alien'), R('ghost', top3=['Ghost']), R('christmas', inc=['Elf', 'Home Alone']), R('halloween', top3=['Halloween']), R('war', inc=['Saving Private Ryan']),
 R('gladiator', top='Gladiator'), R('titanic', top='Titanic'), R('love actually', top='Love Actually'), R('monster', inc=['Monsters, Inc.']),
 # typos on longer titles
 R('interstellr', top='Interstellar'), R('incepton', top='Inception'), R('shawshank redemtion', top='The Shawshank Redemption'), R('forest gump', top='Forrest Gump'),
 R('the dark night', top='The Dark Knight'), R('braking bad', top='Breaking Bad'), R('game of throne', top='Game of Thrones'), R('stranger thing', top='Stranger Things'),
]

# Runs on the NAS: python3 - < libprobe-all.py [only-library-queries]. For every query: search page Everywhere, then "In your library" (where=nas).
# Prints one JSON line per query: library items of each view with their 'why' fields, plus the library list with cast. Read-only.
import json, sys, time, urllib.request, urllib.parse
B = 'http://127.0.0.1:8473'
def req(path, body=None, sid=None):
    h = {'content-type': 'application/json'}
    if sid: h['x-evsiu-session'] = sid
    r = urllib.request.Request(B + path, data=json.dumps(body).encode() if body is not None else None, headers=h, method='POST' if body is not None else 'GET')
    with urllib.request.urlopen(r, timeout=120) as f: return json.loads(f.read())
sid = req('/api/login', {'profileId': [p for p in req('/api/profiles') if p['isAdmin']][0]['id']})['session']
lib = []
p = 1
while True:
    r = req('/api/browse?' + urllib.parse.urlencode({'where': 'nas', 'sort': 'az', 'page': p}), sid=sid)
    lib += r['items']
    if not r.get('hasMore'): break
    p += 1
out = []
for t in lib:
    cast = []
    try:
        d = req('/api/title/%s/%s' % (t['kind'], urllib.parse.quote(t['id'])), sid=sid)
        cast = [c.get('name') for c in (d.get('cast') or d.get('people') or [])][:15]
    except Exception as e: cast = ['ERR ' + str(e)[:60]]
    out.append({'id': t['id'], 'title': t['title'], 'orig': t.get('originalTitle'), 'kind': t['kind'], 'year': t.get('year'), 'genres': t.get('genres'), 'cast': cast})
print(json.dumps({'library': out}, ensure_ascii=False)); sys.stdout.flush()
Q = []
for c in C: Q.append(c['q'])
# library-derived: each title, its first word, a half-typed title, and the top two cast names
for t in out:
    w = t['title'].split()
    Q += [t['title'], w[0], t['title'][:max(3, len(t['title']) // 2)]]
    Q += [c for c in t['cast'][:2] if c and not c.startswith('ERR')]
Q += ['the', 'a', 'love', 'war', 'man', 'dark', 'night', 'girl', 'king', 'star', 'blue', 'red', 'tom', 'john', 'new', 'life', 'home', 'house', 'world', 'last']
seen = set(); Q = [q for q in Q if not (q.lower().strip() in seen or seen.add(q.lower().strip()))]
if len(sys.argv) > 1 and sys.argv[1] == 'lib': Q = [q for q in Q if q not in [c['q'] for c in C]]
for q in Q:
    row = {'q': q}
    for where in ('all', 'nas'):
        t0 = time.time()
        try: r = req('/api/search/page?' + urllib.parse.urlencode({'q': q, 'pageSize': 120, 'where': where}), sid=sid)
        except Exception as e: row[where] = {'err': str(e)[:80]}; continue
        why = r.get('why') or {}
        libi = [i for i in r['items'] if (i.get('availability') or {}).get('state') in ('ready', 'partial')]
        row[where] = {'ms': int((time.time() - t0) * 1000), 'total': r.get('total'), 'lib': r.get('counts', {}).get('library'),
                      'items': [[i['title'], i.get('year'), why.get(i['id'])] for i in libi],
                      'first': [i['title'] for i in r['items'][:5]]}
    print(json.dumps(row, ensure_ascii=False)); sys.stdout.flush()
