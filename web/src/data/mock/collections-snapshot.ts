// The demo's curated collections (shared/catalog/collections.ts) without a TMDB key: REAL, widely known titles only,
// hand-compiled facts (kind · title · year · US certification · runtime · genres · original language · flags) — the
// same columns as popular-snapshot.ts. A certification or runtime that wasn't certain is left blank ('' / 0), and a
// title without a known certification never reaches a Kids profile. Artwork stays the generated placeholder.
//
// TITLES: one line per title — `k;Title;year;cert;runtime;Genre/Genre;lang;flags` (k: m film, s series).
// LISTS: one line per collection — `collection-id: Title | Title | …` (a series that shares a film's name: `Title#s`).

const TITLES = `
s;Arrow;2012;;0;Crime/Drama/Action;en
s;The Flash;2014;;0;Drama/Sci-Fi;en
s;Supergirl;2015;;0;Action/Drama/Sci-Fi;en
s;DC's Legends of Tomorrow;2016;;0;Sci-Fi/Action;en
s;Peacemaker;2022;;0;Comedy/Action/Crime;en
s;Batman: The Animated Series;1992;;0;Animation/Action;en
s;The Mandalorian;2019;;0;Sci-Fi/Action/Adventure;en
s;Andor;2022;;0;Sci-Fi/Drama;en
s;Ahsoka;2023;;0;Sci-Fi/Action;en
s;Star Wars: The Clone Wars;2008;;0;Animation/Sci-Fi/Action;en
s;Star Wars Rebels;2014;;0;Animation/Sci-Fi/Action;en
m;Hocus Pocus;1993;PG;96;Comedy/Family/Fantasy;en
m;Halloween;1978;R;91;Horror/Thriller;en
m;Trick 'r Treat;2007;R;82;Horror/Comedy;en
m;The Nightmare Before Christmas;1993;PG;76;Animation/Family/Fantasy;en
m;Coraline;2009;PG;100;Animation/Family/Fantasy;en
m;Beetlejuice;1988;PG;92;Comedy/Fantasy;en
m;Ghostbusters;1984;PG;105;Comedy/Fantasy;en
m;Hubie Halloween;2020;PG-13;102;Comedy;en;nf
m;Casper;1995;PG;100;Family/Fantasy/Comedy;en
m;Monster House;2006;PG;91;Animation/Family/Comedy;en
m;Hotel Transylvania;2012;PG;91;Animation/Family/Comedy;en
m;ParaNorman;2012;PG;92;Animation/Family/Comedy;en
m;Frankenweenie;2012;PG;87;Animation/Family/Comedy;en
m;The Conjuring;2013;R;112;Horror;en
m;Insidious;2011;PG-13;103;Horror;en
m;The Exorcist;1973;R;122;Horror;en
m;Hereditary;2018;R;127;Horror/Mystery;en
s;The Haunting of Hill House;2018;TV-MA;0;Drama/Mystery;en;nf
m;Poltergeist;1982;PG;114;Horror;en
m;Sinister;2012;R;110;Horror;en
m;Planes, Trains and Automobiles;1987;R;93;Comedy;en
m;Home for the Holidays;1995;PG-13;103;Comedy/Drama;en
m;Pieces of April;2003;PG-13;80;Comedy/Drama;en
m;Thanksgiving;2023;R;106;Horror/Mystery;en
m;Addams Family Values;1993;PG-13;94;Comedy/Fantasy;en
m;Free Birds;2013;PG;91;Animation/Family/Comedy;en
m;Home Alone;1990;PG;103;Comedy/Family;en
m;Elf;2003;PG;97;Comedy/Family/Fantasy;en
m;Love Actually;2003;R;135;Comedy/Romance/Drama;en
m;Die Hard;1988;R;132;Action/Thriller;en
m;National Lampoon's Christmas Vacation;1989;PG-13;97;Comedy;en
m;It's a Wonderful Life;1946;PG;130;Drama/Family/Fantasy;en
m;The Polar Express;2004;G;100;Animation/Family/Fantasy;en
m;A Christmas Story;1983;PG;94;Comedy/Family;en
m;Klaus;2019;PG;96;Animation/Family/Comedy;en;nf
m;The Holiday;2006;PG-13;136;Comedy/Romance;en
m;Arthur Christmas;2011;PG;97;Animation/Family/Comedy;en
m;The Muppet Christmas Carol;1992;G;85;Family/Comedy/Fantasy/Music;en
m;How the Grinch Stole Christmas;2000;PG;104;Family/Comedy/Fantasy;en
m;While You Were Sleeping;1995;PG;103;Comedy/Romance;en
m;Last Christmas;2019;PG-13;103;Comedy/Romance;en
m;Serendipity;2001;PG-13;90;Comedy/Romance;en
m;The Family Stone;2005;PG-13;103;Comedy/Drama/Romance;en
m;When Harry Met Sally...;1989;R;96;Comedy/Romance;en
m;New Year's Eve;2011;PG-13;118;Comedy/Romance;en
m;About Time;2013;R;123;Romance/Drama/Fantasy;en
m;200 Cigarettes;1999;R;101;Comedy/Romance;en
m;Trading Places;1983;R;116;Comedy;en
m;The Poseidon Adventure;1972;PG;117;Action/Adventure/Drama;en
m;The Notebook;2004;PG-13;123;Romance/Drama;en
m;Pride & Prejudice;2005;PG;129;Romance/Drama;en
m;La La Land;2016;PG-13;128;Romance/Drama/Music/Comedy;en
m;Notting Hill;1999;PG-13;124;Romance/Comedy/Drama;en
m;Before Sunrise;1995;R;101;Romance/Drama;en
m;Crazy Rich Asians;2018;PG-13;120;Romance/Comedy;en
m;Titanic;1997;PG-13;194;Romance/Drama;en
m;Selma;2014;PG-13;128;Drama/History;en
m;Hidden Figures;2016;PG;127;Drama/History;en
m;12 Years a Slave;2013;R;134;Drama/History;en
m;Malcolm X;1992;PG-13;202;Drama/History;en
m;Just Mercy;2019;PG-13;137;Drama/Crime;en
s;When They See Us;2019;TV-MA;0;Drama/Crime;en;nf
m;Oppenheimer;2023;R;180;Drama/History;en
m;Everything Everywhere All at Once;2022;R;139;Action/Comedy/Sci-Fi;en
m;CODA;2021;PG-13;111;Drama/Music/Comedy;en
m;Nomadland;2020;R;108;Drama;en
m;Parasite;2019;R;133;Comedy/Thriller/Drama;ko
m;Green Book;2018;PG-13;130;Drama/Comedy;en
m;Moonlight;2016;R;111;Drama;en
m;Spotlight;2015;R;129;Drama;en
m;Argo;2012;R;120;Drama/Thriller;en
m;The Departed;2006;R;151;Crime/Drama/Thriller;en
m;Gladiator;2000;R;155;Action/Drama/Adventure;en
m;Forrest Gump;1994;PG-13;142;Comedy/Drama/Romance;en
m;The Godfather;1972;R;175;Crime/Drama;en
m;Anora;2024;R;139;Comedy/Drama/Romance;en
m;Little Miss Sunshine;2006;R;101;Comedy/Drama;en
m;Thelma & Louise;1991;R;130;Drama/Crime/Adventure;en
m;Due Date;2010;R;95;Comedy;en
m;We're the Millers;2013;R;110;Comedy/Crime;en
m;Nebraska;2013;R;115;Drama/Comedy;en
m;National Lampoon's Vacation;1983;R;98;Comedy;en
m;Brokeback Mountain;2005;R;134;Drama/Romance;en
m;Call Me by Your Name;2017;R;132;Romance/Drama;en
m;Carol;2015;R;118;Drama/Romance;en
m;Love, Simon;2018;PG-13;110;Comedy/Drama/Romance;en
s;Heartstopper;2022;TV-14;30;Drama/Comedy;en;nf
m;Milk;2008;R;128;Drama/History;en
m;Portrait of a Lady on Fire;2019;R;122;Drama/Romance;fr
m;Jurassic Park;1993;PG-13;127;Adventure/Sci-Fi;en
m;Jaws;1975;PG;124;Horror/Thriller/Adventure;en
m;Top Gun: Maverick;2022;PG-13;131;Action/Drama;en
m;Independence Day;1996;PG-13;145;Action/Adventure/Sci-Fi;en
m;Mad Max: Fury Road;2015;R;120;Action/Adventure/Sci-Fi;en
m;Avengers: Endgame;2019;PG-13;181;Action/Adventure/Sci-Fi;en
m;Barbie;2023;PG-13;114;Comedy/Adventure/Fantasy;en
m;Wet Hot American Summer;2001;R;97;Comedy;en
m;The Parent Trap;1998;PG;128;Comedy/Family/Romance;en
m;Moonrise Kingdom;2012;PG-13;94;Comedy/Drama/Romance;en
m;Dirty Dancing;1987;PG-13;100;Drama/Romance/Music;en
m;Luca;2021;PG;95;Animation/Family/Comedy/Fantasy;en
m;Mean Girls;2004;PG-13;97;Comedy;en
m;The Breakfast Club;1985;R;97;Comedy/Drama;en
m;Ferris Bueller's Day Off;1986;PG-13;103;Comedy;en
m;School of Rock;2003;PG-13;109;Comedy/Music/Family;en
m;Clueless;1995;PG-13;97;Comedy/Romance;en
m;Superbad;2007;R;113;Comedy;en
m;Matilda;1996;PG;98;Family/Comedy/Fantasy;en
m;Inside Out;2015;PG;95;Animation/Family/Comedy;en
m;Diary of a Wimpy Kid;2010;PG;94;Comedy/Family;en
m;Wonder;2017;PG;113;Drama/Family;en
m;Roma;2018;R;135;Drama;es
m;Pan's Labyrinth;2006;R;118;Fantasy/Drama/War;es
m;Y tu mamá también;2001;R;106;Drama;es
s;Money Heist;2017;TV-MA;0;Crime/Drama;es;nf
m;Society of the Snow;2023;R;144;Drama/History;es;nf
s;Elite;2018;TV-MA;0;Drama/Crime;es;nf
m;The Secret in Their Eyes;2009;R;129;Crime/Drama/Mystery;es
m;The Orphanage;2007;R;105;Horror/Drama/Mystery;es
m;Wild Tales;2014;R;122;Comedy/Drama/Thriller;es
m;The Dark Knight;2008;PG-13;152;Action/Crime/Drama;en
m;Spider-Man: Into the Spider-Verse;2018;PG;117;Animation/Action/Adventure;en
m;Black Panther;2018;PG-13;134;Action/Adventure/Sci-Fi;en
m;The Incredibles;2004;PG;115;Animation/Family/Action;en
s;The Boys;2019;TV-MA;60;Action/Sci-Fi/Comedy;en
m;Logan;2017;R;137;Action/Drama/Sci-Fi;en
m;Spirited Away;2001;PG;125;Animation/Family/Fantasy;ja;anime
m;Toy Story;1995;G;81;Animation/Family/Comedy;en
m;Coco;2017;PG;105;Animation/Family/Fantasy/Music;en
s;Arcane;2021;TV-14;40;Animation/Sci-Fi/Action;en;nf
s;Avatar: The Last Airbender;2005;TV-Y7;23;Animation/Action/Family;en;kids
s;Bluey;2018;TV-Y;7;Animation/Family;en;kids
s;Bridgerton;2020;TV-MA;60;Drama/Romance;en;nf
m;Past Lives;2023;PG-13;106;Drama/Romance;en
m;10 Things I Hate About You;1999;PG-13;97;Comedy/Romance/Drama;en
m;Pretty Woman;1990;R;119;Comedy/Romance;en
m;Anyone But You;2023;R;103;Comedy/Romance;en
m;How to Lose a Guy in 10 Days;2003;PG-13;116;Comedy/Romance;en
m;Inception;2010;PG-13;148;Action/Sci-Fi/Adventure;en
m;Interstellar;2014;PG-13;169;Sci-Fi/Drama/Adventure;en
m;The Matrix;1999;R;136;Action/Sci-Fi;en
m;Arrival;2016;PG-13;116;Sci-Fi/Drama/Mystery;en
s;Dark;2017;TV-MA;60;Sci-Fi/Mystery/Drama;de;nf
s;Severance;2022;TV-MA;55;Sci-Fi/Drama/Mystery;en
m;Primer;2004;PG-13;77;Sci-Fi/Drama/Thriller;en
m;Tenet;2020;PG-13;150;Action/Sci-Fi/Thriller;en
s;Making a Murderer;2015;TV-14;60;Documentary/Crime;en;nf
s;The Jinx;2015;;0;Documentary/Crime;en
s;Tiger King;2020;TV-MA;45;Documentary/Crime;en;nf
s;Wild Wild Country;2018;TV-MA;0;Documentary/Crime;en;nf
s;Don't F**k with Cats: Hunting an Internet Killer;2019;TV-MA;0;Documentary/Crime;en;nf
s;The Keepers;2017;;0;Documentary/Crime;en;nf
s;Evil Genius;2018;;0;Documentary/Crime;en;nf
s;I'll Be Gone in the Dark;2020;;0;Documentary/Crime;en
s;The Vow;2020;;0;Documentary/Crime;en
s;Murder Among the Mormons;2021;;0;Documentary/Crime;en;nf
m;The Social Network;2010;PG-13;120;Drama;en
m;Catch Me If You Can;2002;PG-13;141;Drama/Crime;en
m;Apollo 13;1995;PG;140;Drama/History/Adventure;en
m;The Wolf of Wall Street;2013;R;180;Crime/Drama/Comedy;en
s;Chernobyl;2019;TV-MA;65;Drama/History;en
m;Schindler's List;1993;R;195;Drama/History/War;en
m;Moneyball;2011;PG-13;133;Drama;en
m;Your Name.;2016;PG;106;Animation/Romance/Drama;ja;anime
s;Attack on Titan;2013;TV-MA;24;Animation/Action/Sci-Fi;ja;anime
s;Demon Slayer: Kimetsu no Yaiba;2019;TV-MA;24;Animation/Action/Fantasy;ja;anime
s;Jujutsu Kaisen;2020;TV-MA;24;Animation/Action/Fantasy;ja;anime
s;Frieren: Beyond Journey's End;2023;TV-14;24;Animation/Adventure/Fantasy;ja;anime
s;Spy x Family;2022;TV-14;24;Animation/Action/Comedy;ja;anime
s;Cowboy Bebop;1998;TV-14;24;Animation/Action/Sci-Fi;ja;anime
m;Akira;1988;R;124;Animation/Sci-Fi/Action;ja;anime
s;One Piece;1999;TV-14;24;Animation/Action/Adventure;ja;anime
s;Chainsaw Man;2022;TV-MA;24;Animation/Action/Fantasy;ja;anime
m;Howl's Moving Castle;2004;PG;119;Animation/Fantasy/Adventure;ja;anime
s;Mushoku Tensei: Jobless Reincarnation;2021;;24;Animation/Fantasy/Adventure;ja;anime
s;Re:ZERO -Starting Life in Another World-;2016;;25;Animation/Fantasy/Drama;ja;anime
m;Princess Mononoke;1997;PG-13;134;Animation/Fantasy/Adventure;ja;anime
s;That Time I Got Reincarnated as a Slime;2018;;24;Animation/Fantasy/Comedy;ja;anime
m;My Neighbor Totoro;1988;G;86;Animation/Family/Fantasy;ja;anime
m;Kiki's Delivery Service;1989;G;103;Animation/Family/Fantasy;ja;anime
m;A Silent Voice;2016;;130;Animation/Drama;ja;anime
m;Whisper of the Heart;1995;G;111;Animation/Drama/Romance;ja;anime
s;K-On!;2009;;24;Animation/Comedy;ja;anime
s;Barakamon;2014;;24;Animation/Comedy;ja;anime
m;Paddington 2;2017;PG;103;Family/Comedy/Adventure;en
m;Finding Nemo;2003;G;100;Animation/Family;en
m;Frozen;2013;PG;102;Animation/Family/Fantasy/Music;en
m;The Lion King;1994;G;88;Animation/Family/Drama;en
m;Encanto;2021;PG;102;Animation/Family/Comedy/Fantasy/Music;en
m;Moana;2016;PG;107;Animation/Family/Adventure/Comedy;en
m;Free Solo;2018;PG-13;100;Documentary;en
s;Planet Earth II;2016;;50;Documentary;en
m;Won't You Be My Neighbor?;2018;PG-13;94;Documentary;en
m;My Octopus Teacher;2020;;85;Documentary;en;nf
m;Jiro Dreams of Sushi;2011;PG;81;Documentary;ja
m;Man on Wire;2008;PG-13;94;Documentary;en
s;The Last Dance;2020;TV-MA;50;Documentary;en
m;Dave Chappelle: Sticks & Stones;2019;TV-MA;65;Comedy;en;nf
m;Bo Burnham: Inside;2021;TV-MA;87;Comedy/Music;en;nf
m;Hannah Gadsby: Nanette;2018;TV-MA;69;Comedy;en;nf
m;Ali Wong: Baby Cobra;2016;TV-MA;60;Comedy;en;nf
m;John Mulaney: Kid Gorgeous at Radio City;2018;TV-MA;65;Comedy;en;nf
m;Eddie Murphy: Raw;1987;R;93;Comedy;en
s;The Queen's Gambit;2020;TV-MA;60;Drama;en;nf
s;Band of Brothers;2001;TV-MA;60;Drama/War;en
s;Mare of Easttown;2021;TV-MA;60;Crime/Drama/Mystery;en
s;Adolescence;2025;TV-MA;60;Crime/Drama;en;nf
s;Baby Reindeer;2024;TV-MA;35;Drama;en;nf
s;Beef;2023;TV-MA;35;Comedy/Drama;en;nf
m;Ocean's Eleven;2001;PG-13;116;Crime/Thriller;en
m;Heat;1995;R;170;Crime/Drama/Action;en
m;Inside Man;2006;R;129;Crime/Thriller/Drama;en
m;Baby Driver;2017;R;113;Action/Crime;en
m;The Italian Job;2003;PG-13;111;Action/Crime;en
s;Lupin;2021;TV-MA;45;Crime/Drama/Mystery;fr;nf
m;Logan Lucky;2017;PG-13;118;Comedy/Crime;en
m;Casino Royale;2006;PG-13;144;Action/Adventure/Thriller;en
m;Mission: Impossible - Fallout;2018;PG-13;147;Action/Adventure/Thriller;en
m;The Bourne Identity;2002;PG-13;119;Action/Mystery/Thriller;en
m;Tinker Tailor Soldier Spy;2011;R;127;Drama/Thriller/Mystery;en
s;Slow Horses;2022;TV-MA;50;Drama/Crime;en
s;The Americans;2013;TV-MA;50;Drama/Crime;en
m;Kingsman: The Secret Service;2014;R;129;Action/Adventure/Comedy;en
m;Mr. & Mrs. Smith;2005;PG-13;120;Action/Comedy;en
m;Twister;1996;PG-13;113;Action/Adventure/Drama;en
m;The Day After Tomorrow;2004;PG-13;124;Action/Sci-Fi/Thriller;en
m;San Andreas;2015;PG-13;114;Action/Thriller;en
m;2012;2009;PG-13;158;Action/Sci-Fi/Adventure;en
m;Armageddon;1998;PG-13;151;Action/Sci-Fi/Adventure/Thriller;en
m;Deep Impact;1998;PG-13;120;Action/Drama/Sci-Fi;en
m;The Impossible;2012;PG-13;114;Drama/Thriller;en
m;Twisters;2024;PG-13;122;Action/Adventure/Thriller;en
m;Cast Away;2000;PG-13;143;Adventure/Drama;en
m;The Martian;2015;PG-13;144;Drama/Adventure/Sci-Fi;en
m;127 Hours;2010;R;94;Adventure/Drama/Thriller;en
m;The Revenant;2015;R;157;Western/Drama/Adventure;en
m;Life of Pi;2012;PG;127;Adventure/Drama;en
s;Yellowjackets;2021;TV-MA;55;Drama/Mystery;en
m;Enter the Dragon;1973;R;102;Action;en
m;Crouching Tiger, Hidden Dragon;2000;PG-13;120;Action/Adventure/Drama/Romance;zh
m;The Raid;2011;R;101;Action/Crime/Thriller;id
m;Kill Bill: Vol. 1;2003;R;111;Action/Crime;en
s;Cobra Kai;2018;TV-14;30;Action/Drama/Comedy;en;nf
m;Kung Fu Panda;2008;PG;90;Animation/Action/Family/Comedy;en
m;The Good, the Bad and the Ugly;1966;R;161;Western;it
m;Unforgiven;1992;R;131;Western/Drama;en
m;True Grit;2010;PG-13;110;Western/Drama/Adventure;en
m;Django Unchained;2012;R;165;Western/Drama;en
s;Yellowstone;2018;TV-MA;60;Western/Drama;en
m;3:10 to Yuma;2007;R;122;Western/Action/Drama;en
m;Butch Cassidy and the Sundance Kid;1969;PG;110;Western/Drama/Crime;en
m;Saving Private Ryan;1998;R;169;Drama/History/War;en
m;1917;2019;R;119;War/Drama/History;en
m;Dunkirk;2017;PG-13;106;War/Action/Drama;en
m;Apocalypse Now;1979;R;147;War/Drama;en
m;Full Metal Jacket;1987;R;117;Drama/War;en
m;Hacksaw Ridge;2016;R;139;War/Drama/History;en
m;All Quiet on the Western Front;2022;R;148;War/Drama/History;de;nf
m;Rocky;1976;PG;120;Drama;en
m;Remember the Titans;2000;PG;113;Drama;en
m;Creed;2015;PG-13;133;Drama;en
m;Ford v Ferrari;2019;PG-13;153;Drama/Action/History;en
s;Friday Night Lights;2006;TV-PG;45;Drama;en
s;Ted Lasso;2020;TV-MA;35;Comedy/Drama;en
m;Hoosiers;1986;PG;114;Drama;en
m;The Sound of Music;1965;G;174;Drama/Family/Music/Romance;en
m;The Greatest Showman;2017;PG;105;Drama/Music/Family;en
m;Mamma Mia!;2008;PG-13;108;Comedy/Romance/Music;en
m;Les Misérables;2012;PG-13;158;Drama/History/Music/Romance;en
m;Grease;1978;PG;110;Romance/Comedy/Music;en
m;Wicked;2024;PG;160;Fantasy/Drama/Romance/Music;en
m;Singin' in the Rain;1952;G;103;Comedy/Music/Romance;en
m;Scream;1996;R;111;Horror/Mystery;en
m;A Nightmare on Elm Street;1984;R;91;Horror;en
m;Friday the 13th;1980;R;95;Horror/Mystery/Thriller;en
m;The Texas Chain Saw Massacre;1974;R;83;Horror;en
m;X;2022;R;105;Horror/Mystery/Thriller;en
m;Black Christmas;1974;R;98;Horror;en
m;The Ring;2002;PG-13;115;Horror/Mystery;en
m;It Follows;2015;R;100;Horror/Mystery/Thriller;en
m;Talk to Me;2023;R;95;Horror/Thriller;en
m;Gone Girl;2014;R;149;Mystery/Thriller/Drama;en
m;Black Swan;2010;R;108;Drama/Thriller;en
m;Shutter Island;2010;R;138;Drama/Thriller/Mystery;en
m;Prisoners;2013;R;153;Drama/Thriller/Crime;en
m;Se7en;1995;R;127;Crime/Mystery/Thriller;en
m;Memento;2000;R;113;Mystery/Thriller;en
s;You;2018;TV-MA;45;Crime/Drama;en;nf
m;The Silence of the Lambs;1991;R;118;Crime/Drama/Thriller/Horror;en
m;Gravity;2013;PG-13;91;Sci-Fi/Thriller/Drama;en
m;2001: A Space Odyssey;1968;G;149;Sci-Fi/Mystery/Adventure;en
m;Alien;1979;R;117;Horror/Sci-Fi;en
s;The Expanse;2015;TV-14;45;Sci-Fi/Drama/Mystery;en
s;For All Mankind;2019;TV-MA;60;Drama/Sci-Fi;en
m;Ad Astra;2019;PG-13;123;Sci-Fi/Drama/Adventure;en
m;Back to the Future;1985;PG;116;Adventure/Comedy/Sci-Fi;en
m;Looper;2012;R;119;Action/Thriller/Sci-Fi;en
m;Groundhog Day;1993;PG;101;Romance/Fantasy/Comedy/Drama;en
m;Edge of Tomorrow;2014;PG-13;113;Action/Sci-Fi;en
m;12 Monkeys;1995;R;129;Sci-Fi/Mystery/Thriller;en
s;Doctor Who;2005;TV-PG;45;Sci-Fi/Action/Drama;en
m;Children of Men;2006;R;109;Drama/Action/Thriller/Sci-Fi;en
m;The Hunger Games;2012;PG-13;142;Sci-Fi/Adventure/Action;en
m;Blade Runner 2049;2017;R;164;Sci-Fi/Drama;en
s;The Handmaid's Tale;2017;TV-MA;55;Drama/Sci-Fi;en
s;Squid Game;2021;TV-MA;55;Action/Mystery/Drama;ko;nf
s;Black Mirror;2011;TV-MA;60;Sci-Fi/Drama/Mystery;en;nf
s;The Last of Us;2023;TV-MA;55;Drama/Sci-Fi;en
m;Blade Runner;1982;R;117;Sci-Fi/Drama/Thriller;en
m;Ghost in the Shell;1995;;83;Animation/Sci-Fi/Action;ja;anime
s;Cyberpunk: Edgerunners;2022;TV-MA;25;Animation/Sci-Fi/Action;ja;nf anime
s;Altered Carbon;2018;TV-MA;55;Sci-Fi/Drama;en;nf
m;Upgrade;2018;R;100;Action/Thriller/Sci-Fi;en
m;The Lord of the Rings: The Fellowship of the Ring;2001;PG-13;179;Adventure/Fantasy/Action;en
m;The Lord of the Rings: The Two Towers;2002;PG-13;179;Adventure/Fantasy/Action;en
m;The Lord of the Rings: The Return of the King;2003;PG-13;201;Adventure/Fantasy/Action;en
s;Game of Thrones;2011;TV-MA;60;Fantasy/Drama/Action;en
s;House of the Dragon;2022;TV-MA;60;Fantasy/Drama/Action;en
m;Willow;1988;PG;126;Fantasy/Adventure/Action;en
s;Downton Abbey;2010;TV-PG;60;Drama;en
s;The Crown;2016;TV-MA;58;Drama;en;nf
m;Little Women;2019;PG;135;Drama/Romance;en
m;Sense and Sensibility;1995;PG;136;Drama/Romance;en
m;Emma.;2020;PG;125;Comedy/Drama/Romance;en
s;Peaky Blinders;2013;TV-MA;60;Drama/Crime;en
m;To Kill a Mockingbird;1962;;129;Crime/Drama;en
m;A Few Good Men;1992;R;138;Drama/Thriller;en
m;12 Angry Men;1957;;97;Drama;en
m;Erin Brockovich;2000;R;131;Drama;en
s;Suits;2011;TV-14;43;Drama/Comedy;en
s;Better Call Saul;2015;TV-MA;50;Crime/Drama;en
m;My Cousin Vinny;1992;R;120;Comedy/Crime;en
m;Anatomy of a Fall;2023;R;152;Crime/Drama/Thriller;fr
s;Grey's Anatomy;2005;TV-14;43;Drama;en
s;ER;1994;TV-14;44;Drama;en
s;House;2004;TV-14;44;Drama/Mystery/Comedy;en
s;Scrubs;2001;;22;Comedy/Drama;en
s;The Pitt;2025;TV-MA;50;Drama;en
s;The Good Doctor;2017;TV-14;43;Drama;en
m;Patch Adams;1998;PG-13;115;Comedy/Drama;en
m;All the President's Men;1976;PG;138;Drama/History/Thriller;en
s;House of Cards;2013;TV-MA;50;Drama;en;nf
s;Veep;2012;TV-MA;28;Comedy;en
m;The Post;2017;PG-13;116;Drama/History/Thriller;en
m;Vice;2018;R;132;Drama/Comedy/History;en
m;Conclave;2024;PG;120;Drama/Mystery/Thriller;en
m;Lady Bird;2017;R;94;Comedy/Drama;en
m;Boyhood;2014;R;165;Drama;en
m;Stand by Me;1986;R;89;Crime/Drama/Adventure;en
m;The Perks of Being a Wallflower;2012;PG-13;103;Drama;en
m;Eighth Grade;2018;R;94;Comedy/Drama;en
s;Sex Education;2019;TV-MA;50;Comedy/Drama;en;nf
s;Never Have I Ever;2020;TV-14;30;Comedy/Drama;en;nf
m;Booksmart;2019;R;102;Comedy;en
s;Euphoria;2019;TV-MA;55;Drama;en
s;Stranger Things;2016;TV-14;50;Drama/Sci-Fi/Mystery;en;nf
s;The Office;2005;TV-14;22;Comedy;en
s;Parks and Recreation;2009;;22;Comedy;en
s;Brooklyn Nine-Nine;2013;TV-14;22;Comedy/Crime;en
s;Abbott Elementary;2021;TV-PG;22;Comedy;en
m;Office Space;1999;R;89;Comedy;en
m;The Devil Wears Prada;2006;PG-13;109;Comedy/Drama/Romance;en
s;The Bear;2022;TV-MA;30;Comedy/Drama;en
s;30 Rock;2006;;22;Comedy;en
m;Fargo;1996;R;98;Crime/Drama/Thriller;en
m;In Bruges;2008;R;107;Comedy/Drama/Crime;en
m;The Banshees of Inisherin;2022;R;114;Drama/Comedy;en
m;Dr. Strangelove or: How I Learned to Stop Worrying and Love the Bomb;1964;PG;95;Comedy/War;en
s;Barry;2018;TV-MA;30;Comedy/Crime/Drama;en
s;Fleabag;2016;TV-MA;27;Comedy/Drama;en
m;Heathers;1989;R;103;Comedy/Crime;en
m;The Death of Stalin;2017;R;107;Comedy/History/Drama;en
m;Don't Look Up;2021;R;138;Comedy/Drama/Sci-Fi;en;nf
m;Triangle of Sadness;2022;R;147;Comedy/Drama;en
s;Succession;2018;TV-MA;60;Drama/Comedy;en
m;Network;1976;R;121;Drama;en
m;The Truman Show;1998;PG;103;Comedy/Drama;en
m;Idiocracy;2006;R;84;Comedy/Sci-Fi/Adventure;en
s;The White Lotus;2021;TV-MA;60;Comedy/Drama;en
m;This Is Spinal Tap;1984;R;82;Comedy/Music;en
m;What We Do in the Shadows;2014;R;86;Comedy/Horror;en
s;What We Do in the Shadows;2019;TV-MA;25;Comedy/Fantasy;en
m;Best in Show;2000;PG-13;90;Comedy;en
s;Modern Family;2009;TV-PG;22;Comedy;en
s;Blue Planet II;2017;TV-G;60;Documentary;en
m;March of the Penguins;2005;G;80;Documentary;fr
m;Earth;2007;G;90;Documentary;en
m;Chimpanzee;2012;G;78;Documentary;en
m;Born in China;2016;G;79;Documentary;en
s;Our Planet;2019;;50;Documentary;en;nf
m;Amy;2015;R;128;Documentary/Music;en
m;Summer of Soul (...Or, When the Revolution Could Not Be Televised);2021;PG-13;118;Documentary/Music;en
m;Gimme Shelter;1970;R;91;Documentary/Music;en
m;Stop Making Sense;1984;;88;Documentary/Music;en
m;Miss Americana;2020;TV-MA;85;Documentary/Music;en;nf
m;20 Feet from Stardom;2013;PG-13;91;Documentary/Music;en
m;Searching for Sugar Man;2012;PG-13;86;Documentary/Music;en
m;Chef;2014;R;115;Comedy/Drama;en
m;Ratatouille;2007;G;111;Animation/Comedy/Family;en
m;Julie & Julia;2009;PG-13;123;Drama/Comedy/Romance;en
s;Chef's Table;2015;;50;Documentary;en;nf
s;Salt Fat Acid Heat;2018;;45;Documentary;en;nf
s;Somebody Feed Phil;2018;;50;Documentary;en;nf
m;Cloudy with a Chance of Meatballs;2009;PG;90;Animation/Family/Comedy;en
m;Willy Wonka & the Chocolate Factory;1971;G;100;Family/Fantasy/Comedy;en
s;Anthony Bourdain: Parts Unknown;2013;;43;Documentary;en
s;Long Way Round;2004;;50;Documentary;en
s;Down to Earth with Zac Efron;2020;;40;Documentary;en;nf
m;The Way;2010;PG-13;123;Drama/Adventure;en
m;Wild;2014;R;115;Drama/Adventure;en
m;Eat Pray Love;2010;PG-13;133;Drama/Romance;en
m;The Secret Life of Walter Mitty;2013;PG;114;Adventure/Comedy/Drama/Fantasy;en
s;Survivor;2000;TV-PG;45;Reality;en
s;The Amazing Race;2001;TV-PG;45;Reality;en
s;RuPaul's Drag Race;2009;TV-14;60;Reality;en
s;The Traitors;2023;;60;Reality;en
s;Love Is Blind;2020;TV-MA;50;Reality;en;nf
s;Top Chef;2006;TV-14;45;Reality;en
s;The Great British Bake Off;2010;;60;Reality;en
s;MasterChef;2010;TV-PG;45;Reality;en
s;Nailed It!;2018;TV-PG;30;Reality/Comedy;en;nf
s;Chopped;2009;TV-G;45;Reality;en
s;Hell's Kitchen;2005;TV-14;45;Reality;en
s;Kids Baking Championship;2015;TV-G;45;Reality;en
s;Crash Landing on You;2019;;80;Drama/Comedy;ko;nf
s;Extraordinary Attorney Woo;2022;;70;Drama/Comedy;ko
s;Goblin;2016;;80;Drama/Fantasy;ko
s;Reply 1988;2015;;90;Drama/Comedy;ko
s;Vincenzo;2021;;80;Drama/Crime/Comedy;ko
s;Kingdom;2019;TV-MA;50;Drama/Mystery;ko;nf
s;Queen of Tears;2024;;80;Drama;ko
m;3 Idiots;2009;PG-13;170;Comedy/Drama;hi
m;Dangal;2016;;161;Drama/Action;hi
m;Lagaan: Once Upon a Time in India;2001;PG;224;Drama/Romance;hi
m;Dilwale Dulhania Le Jayenge;1995;;190;Comedy/Drama/Romance;hi
s;Sacred Games;2018;TV-MA;50;Crime/Drama;hi;nf
m;Zindagi Na Milegi Dobara;2011;;155;Comedy/Drama;hi
m;Jawan;2023;;169;Action/Thriller;hi
m;Amélie;2001;R;122;Comedy/Romance;fr
m;The Intouchables;2011;R;113;Drama/Comedy;fr
m;La Haine;1995;;98;Drama/Crime;fr
s;Call My Agent!;2015;;52;Comedy/Drama;fr
m;Titane;2021;R;108;Horror/Drama/Sci-Fi;fr
m;Seven Samurai;1954;;207;Action/Drama;ja
m;Shoplifters;2018;R;121;Drama/Crime;ja
m;Drive My Car;2021;;179;Drama;ja
m;Godzilla Minus One;2023;PG-13;125;Sci-Fi/Horror/Action;ja
s;Alice in Borderland;2020;TV-MA;50;Sci-Fi/Mystery/Drama;ja;nf
m;Perfect Days;2023;PG;124;Drama;ja
m;Rashomon;1950;;88;Crime/Drama/Mystery;ja
s;Sherlock;2010;TV-14;90;Crime/Drama/Mystery;en
s;Broadchurch;2013;;48;Crime/Drama/Mystery;en
s;Derry Girls;2018;;23;Comedy;en
s;Line of Duty;2012;;60;Crime/Drama;en
s;The Bridge;2011;;58;Crime/Drama/Mystery;sv
s;The Killing;2007;;55;Crime/Drama/Mystery;da
m;The Girl with the Dragon Tattoo;2009;R;152;Crime/Drama/Mystery/Thriller;sv
s;Trapped;2015;;50;Crime/Drama/Mystery;is
m;Headhunters;2011;R;100;Thriller/Crime/Action;no
s;The Chestnut Man;2021;TV-MA;55;Crime/Drama/Mystery;da;nf
m;The Keeper of Lost Causes;2013;;97;Crime/Mystery/Thriller;da
s;Schitt's Creek;2015;TV-14;22;Comedy;en
m;The Princess Bride;1987;PG;98;Adventure/Family/Fantasy/Comedy/Romance;en
m;Babe;1995;G;91;Comedy/Family/Drama;en
m;Uncut Gems;2019;R;135;Crime/Drama/Thriller;en
m;Sicario;2015;R;121;Action/Crime/Thriller;en
m;No Country for Old Men;2007;R;122;Crime/Drama/Thriller;en
m;Speed;1994;R;116;Action/Thriller/Adventure;en
s;Mindhunter;2017;TV-MA;60;Crime/Drama;en;nf
s;Breaking Bad;2008;TV-MA;47;Drama/Crime;en
m;A Quiet Place;2018;PG-13;90;Horror/Drama/Sci-Fi;en
m;The Fault in Our Stars;2014;PG-13;126;Romance/Drama;en
m;Up;2009;PG;96;Animation/Comedy/Family/Adventure;en
m;Marley & Me;2008;PG;115;Comedy/Family/Drama;en
m;The Green Mile;1999;R;189;Fantasy/Drama/Crime;en
m;Grave of the Fireflies;1988;;89;Animation/Drama/War;ja;anime
m;Manchester by the Sea;2016;R;137;Drama;en
s;This Is Us;2016;TV-14;45;Drama/Comedy;en
m;A Monster Calls;2016;PG-13;108;Drama/Fantasy;en
s;Gilmore Girls;2000;TV-PG;44;Comedy/Drama;en
m;You've Got Mail;1998;PG;119;Comedy/Romance;en
m;Eternal Sunshine of the Spotless Mind;2004;R;108;Sci-Fi/Drama/Romance;en
m;Fight Club;1999;R;139;Drama;en
m;The Prestige;2006;PG-13;130;Drama/Mystery/Sci-Fi;en
m;Mulholland Drive;2001;R;147;Thriller/Drama/Mystery;en
m;The Pursuit of Happyness;2006;PG-13;117;Drama;en
m;Dead Poets Society;1989;PG;128;Drama/Comedy;en
m;The Shawshank Redemption;1994;R;142;Drama/Crime;en
m;Step Brothers;2008;R;98;Comedy;en
m;Anchorman: The Legend of Ron Burgundy;2004;PG-13;94;Comedy;en
m;Bridesmaids;2011;R;125;Comedy/Romance;en
m;The Hangover;2009;R;100;Comedy;en
s;It's Always Sunny in Philadelphia;2005;TV-MA;22;Comedy;en
m;Airplane!;1980;PG;88;Comedy;en
m;E.T. the Extra-Terrestrial;1982;PG;115;Sci-Fi/Adventure/Family;en
s;Friends;1994;TV-14;22;Comedy;en
s;Seinfeld;1989;TV-PG;22;Comedy;en
s;How I Met Your Mother;2005;TV-14;22;Comedy;en
m;Fantastic Mr. Fox;2009;PG;87;Animation/Comedy/Family/Adventure;en
m;Run Lola Run;1998;R;81;Action/Drama/Thriller;de
m;The Godfather Part II;1974;R;202;Drama/Crime;en
m;Lawrence of Arabia;1962;PG;228;Adventure/Drama/History/War;en
m;The Irishman;2019;R;209;Crime/Drama/History;en;nf
m;Killers of the Flower Moon;2023;R;206;Crime/Drama/History;en
s;Frasier;1993;TV-PG;22;Comedy;en
s;The Golden Girls;1985;TV-PG;24;Comedy;en
m;Pulp Fiction;1994;R;154;Thriller/Crime;en
m;Taxi Driver;1976;R;114;Crime/Drama;en
m;The Tree of Life;2011;PG-13;139;Drama/Fantasy;en
m;Amour;2012;PG-13;127;Drama/Romance;fr
s;The Wire;2002;TV-MA;60;Crime/Drama;en
m;GoodFellas;1990;R;145;Drama/Crime;en
m;The Big Lebowski;1998;R;117;Comedy/Crime;en
m;The Rocky Horror Picture Show;1975;R;100;Comedy/Horror/Music;en
m;Donnie Darko;2001;R;113;Fantasy/Drama/Mystery;en
m;The Room;2003;R;99;Drama/Romance;en
m;Coherence;2013;;89;Thriller/Sci-Fi/Mystery;en
m;Short Term 12;2013;R;96;Drama;en
m;Columbus;2017;;104;Drama;en
m;Paterson;2016;R;118;Drama/Comedy/Romance;en
m;The Station Agent;2003;R;89;Drama/Comedy;en
m;Hunt for the Wilderpeople;2016;PG-13;101;Adventure/Comedy/Drama;en
m;Timecrimes;2007;R;92;Sci-Fi/Thriller;es
m;Frank;2014;R;95;Comedy/Drama/Music;en
m;Casablanca;1942;PG;102;Drama/Romance/War;en
m;Citizen Kane;1941;PG;119;Mystery/Drama;en
m;Psycho;1960;R;109;Horror/Thriller/Mystery;en
m;Vertigo;1958;PG;128;Mystery/Romance/Thriller;en
m;Some Like It Hot;1959;;121;Comedy/Romance/Crime;en
m;Rear Window;1954;PG;112;Thriller/Mystery;en
m;Star Wars;1977;PG;121;Adventure/Action/Sci-Fi;en
m;Annie Hall;1977;PG;93;Comedy/Romance/Drama;en
m;Raiders of the Lost Ark;1981;PG;115;Adventure/Action;en
m;The Empire Strikes Back;1980;PG;124;Adventure/Action/Sci-Fi;en
m;Top Gun;1986;PG;110;Action/Drama;en
s;Cheers;1982;;22;Comedy;en
m;Get Out;2017;R;104;Mystery/Thriller/Horror;en
m;Iron Man;2008;PG-13;126;Action/Sci-Fi/Adventure;en
m;The Avengers;2012;PG-13;143;Sci-Fi/Action/Adventure;en
m;Captain America: The Winter Soldier;2014;PG-13;136;Action/Adventure/Sci-Fi;en
m;Guardians of the Galaxy;2014;PG-13;121;Action/Sci-Fi/Adventure/Comedy;en
m;Avengers: Infinity War;2018;PG-13;149;Adventure/Action/Sci-Fi;en
s;WandaVision;2021;TV-PG;35;Sci-Fi/Comedy/Drama;en
s;Loki;2021;TV-14;50;Drama/Sci-Fi;en
m;Thor: Ragnarok;2017;PG-13;131;Action/Adventure/Sci-Fi/Comedy;en
m;Batman Begins;2005;PG-13;140;Action/Crime/Drama;en
m;Wonder Woman;2017;PG-13;141;Action/Adventure/Fantasy;en
m;The Batman;2022;PG-13;177;Crime/Mystery/Thriller;en
m;Joker;2019;R;122;Crime/Thriller/Drama;en
m;Man of Steel;2013;PG-13;143;Action/Adventure/Sci-Fi;en
m;Aquaman;2018;PG-13;143;Action/Adventure/Fantasy;en
m;Return of the Jedi;1983;PG;132;Adventure/Action/Sci-Fi;en
m;Star Wars: Episode I - The Phantom Menace;1999;PG;136;Adventure/Action/Sci-Fi;en
m;Star Wars: The Force Awakens;2015;PG-13;136;Adventure/Action/Sci-Fi;en
m;Rogue One: A Star Wars Story;2016;PG-13;133;Action/Adventure/Sci-Fi;en
m;Harry Potter and the Philosopher's Stone;2001;PG;152;Adventure/Fantasy/Family;en
m;Harry Potter and the Chamber of Secrets;2002;PG;161;Adventure/Fantasy/Family;en
m;Harry Potter and the Prisoner of Azkaban;2004;PG;141;Adventure/Fantasy/Family;en
m;Harry Potter and the Goblet of Fire;2005;PG-13;157;Adventure/Fantasy/Family;en
m;Harry Potter and the Order of the Phoenix;2007;PG-13;138;Adventure/Fantasy/Mystery;en
m;Harry Potter and the Half-Blood Prince;2009;PG;153;Adventure/Fantasy/Mystery;en
m;Fantastic Beasts and Where to Find Them;2016;PG-13;133;Adventure/Fantasy;en
m;Dr. No;1962;PG;110;Adventure/Action/Thriller;en
m;From Russia with Love;1963;PG;115;Action/Thriller/Adventure;en
m;Goldfinger;1964;PG;110;Adventure/Action/Thriller;en
m;GoldenEye;1995;PG-13;130;Adventure/Action/Thriller;en
m;Skyfall;2012;PG-13;143;Action/Adventure/Thriller;en
m;No Time to Die;2021;PG-13;163;Action/Adventure/Thriller;en
m;The Fast and the Furious;2001;PG-13;106;Action/Crime/Thriller;en
m;2 Fast 2 Furious;2003;PG-13;107;Action/Crime/Thriller;en
m;Fast Five;2011;PG-13;130;Action/Thriller/Crime;en
m;Fast & Furious 6;2013;PG-13;130;Action/Thriller/Crime;en
m;Furious 7;2015;PG-13;137;Action/Thriller/Crime;en
m;Fast X;2023;PG-13;141;Action/Crime/Thriller;en
m;The Hobbit: An Unexpected Journey;2012;PG-13;169;Adventure/Fantasy/Action;en
m;The Hobbit: The Desolation of Smaug;2013;PG-13;161;Adventure/Fantasy/Action;en
m;The Hobbit: The Battle of the Five Armies;2014;PG-13;144;Adventure/Fantasy/Action;en
m;Mission: Impossible;1996;PG-13;110;Adventure/Action/Thriller;en
m;Mission: Impossible II;2000;PG-13;123;Adventure/Action/Thriller;en
m;Mission: Impossible III;2006;PG-13;126;Adventure/Action/Thriller;en
m;Mission: Impossible - Ghost Protocol;2011;PG-13;133;Action/Thriller/Adventure;en
m;Mission: Impossible - Rogue Nation;2015;PG-13;131;Action/Adventure/Thriller;en
m;The Lost World: Jurassic Park;1997;PG-13;129;Adventure/Action/Sci-Fi;en
m;Jurassic Park III;2001;PG-13;92;Adventure/Action/Sci-Fi;en
m;Jurassic World;2015;PG-13;124;Action/Adventure/Sci-Fi;en
m;Jurassic World: Fallen Kingdom;2018;PG-13;128;Action/Adventure/Sci-Fi;en
m;Toy Story 2;1999;G;92;Animation/Family/Comedy;en
m;Toy Story 3;2010;G;103;Animation/Family/Comedy;en
m;Toy Story 4;2019;G;100;Animation/Family/Comedy;en
m;John Wick;2014;R;101;Action/Thriller;en
m;John Wick: Chapter 2;2017;R;122;Action/Thriller/Crime;en
m;John Wick: Chapter 3 - Parabellum;2019;R;131;Action/Thriller/Crime;en
m;John Wick: Chapter 4;2023;R;170;Action/Thriller/Crime;en
m;Indiana Jones and the Temple of Doom;1984;PG;118;Adventure/Action;en
m;Indiana Jones and the Last Crusade;1989;PG-13;127;Adventure/Action;en
m;Indiana Jones and the Kingdom of the Crystal Skull;2008;PG-13;122;Adventure/Action;en
m;Indiana Jones and the Dial of Destiny;2023;PG-13;154;Adventure/Action;en
m;Midsommar;2019;R;148;Horror/Drama/Mystery;en
m;The Lighthouse;2019;R;109;Drama/Fantasy/Horror;en
m;Ex Machina;2015;R;108;Drama/Sci-Fi;en
m;Ponyo;2008;G;101;Animation/Fantasy/Family;ja;anime
m;The Boy and the Heron;2023;PG-13;124;Animation/Adventure/Fantasy;ja;anime
m;Castle in the Sky;1986;PG;125;Animation/Adventure/Fantasy;ja;anime
m;WALL·E;2008;G;98;Animation/Family/Sci-Fi;en
m;Monsters, Inc.;2001;G;92;Animation/Comedy/Family;en
m;Spider-Man: No Way Home;2021;PG-13;148;Action/Adventure/Sci-Fi;en
m;The Invisible Man;2020;R;124;Horror/Sci-Fi/Thriller;en
m;Paranormal Activity;2007;R;86;Horror/Mystery;en
m;M3GAN;2022;PG-13;102;Sci-Fi/Horror;en
m;Five Nights at Freddy's;2023;PG-13;110;Horror/Mystery;en
m;The Purge;2013;R;85;Horror/Thriller;en
m;Zootopia;2016;PG;108;Animation/Adventure/Family/Comedy;en
m;Tangled;2010;PG;100;Animation/Family/Fantasy;en
m;Beauty and the Beast;1991;G;84;Romance/Family/Animation/Fantasy;en
m;Aladdin;1992;G;90;Animation/Family/Adventure/Fantasy;en
m;Shrek;2001;PG;90;Animation/Comedy/Fantasy/Adventure/Family;en
m;Shrek 2;2004;PG;93;Animation/Comedy/Fantasy/Adventure/Family;en
m;How to Train Your Dragon;2010;PG;98;Fantasy/Adventure/Animation/Family;en
m;The Wild Robot;2024;PG;102;Animation/Sci-Fi/Family;en
m;Madagascar;2005;PG;86;Animation/Family/Comedy;en
m;Puss in Boots: The Last Wish;2022;PG;102;Animation/Family/Fantasy/Adventure;en
s;The Sopranos;1999;TV-MA;55;Crime/Drama;en
s;Six Feet Under;2001;TV-MA;55;Drama;en
s;True Detective;2014;TV-MA;60;Crime/Drama/Mystery;en
m;I, Tonya;2017;R;120;Drama/Comedy;en
m;Longlegs;2024;R;101;Horror/Crime/Thriller;en
m;The Hurt Locker;2008;R;131;Drama/Thriller/War;en
m;Slumdog Millionaire;2008;R;120;Drama/Romance;en
m;The Shape of Water;2017;R;123;Drama/Fantasy/Romance;en
m;Birdman or (The Unexpected Virtue of Ignorance);2014;R;119;Drama/Comedy;en
m;The Artist;2011;PG-13;100;Drama/Comedy/Romance;fr
m;The King's Speech;2010;R;118;Drama/History;en
m;Million Dollar Baby;2004;PG-13;132;Drama;en
m;A Beautiful Mind;2001;PG-13;135;Drama/Romance;en
m;Chicago;2002;PG-13;113;Comedy/Crime/Music;en
m;Dune;2021;PG-13;155;Sci-Fi/Adventure;en
m;Despicable Me;2010;PG;95;Animation/Family/Comedy;en
m;Men in Black;1997;PG-13;98;Action/Comedy/Sci-Fi;en
m;Zombieland;2009;R;88;Comedy/Horror;en
m;Bad Boys;1995;R;119;Action/Comedy/Crime;en
m;Avatar;2009;PG-13;162;Sci-Fi/Adventure/Action;en
m;Deadpool;2016;R;108;Action/Comedy;en
m;Juno;2007;PG-13;96;Comedy/Drama;en
m;Saw;2004;R;103;Horror/Thriller;en
m;Minions;2015;PG;91;Animation/Family/Comedy;en
m;The Super Mario Bros. Movie;2023;PG;92;Animation/Family/Comedy/Adventure;en
m;Sing;2016;PG;108;Animation/Family/Comedy/Music;en
m;The Secret Life of Pets;2016;PG;87;Animation/Family/Comedy;en
m;The Lorax;2012;PG;86;Animation/Family/Comedy;en
m;Gremlins;1984;PG;106;Comedy/Horror/Fantasy;en
m;The Goonies;1985;PG;114;Adventure/Comedy/Family;en
m;Kubo and the Two Strings;2016;PG;101;Animation/Family/Fantasy/Adventure;en
m;Missing Link;2019;PG;95;Animation/Family/Comedy/Adventure;en
m;The Boxtrolls;2014;PG;96;Animation/Family/Comedy/Fantasy;en
m;Godzilla;2014;PG-13;123;Action/Sci-Fi/Adventure;en
m;Pacific Rim;2013;PG-13;131;Action/Sci-Fi/Adventure;en
m;Kong: Skull Island;2017;PG-13;118;Action/Adventure/Fantasy;en
m;300;2006;R;117;Action/Fantasy/War;en
m;Lost in Translation;2003;R;102;Drama/Comedy/Romance;en
m;Atonement;2007;R;123;Drama/Romance/War;en
s;Fargo;2014;TV-MA;55;Crime/Drama;en
s;American Horror Story;2011;TV-MA;45;Horror/Drama;en
s;Atlanta;2016;TV-MA;30;Comedy/Drama;en
s;The Shield;2002;TV-MA;45;Crime/Drama;en
s;Mad Men;2007;TV-14;47;Drama;en
s;The Walking Dead;2010;TV-MA;44;Horror/Drama;en
s;Dexter;2006;TV-MA;53;Crime/Drama;en
s;Homeland;2011;TV-MA;55;Drama/Thriller;en
s;Billions;2016;TV-MA;60;Drama;en
s;Shameless;2011;TV-MA;55;Comedy/Drama;en
s;Outlander;2014;TV-MA;60;Drama/Fantasy;en
s;Spartacus;2010;TV-MA;55;Action/Drama;en
s;Power;2014;TV-MA;55;Crime/Drama;en
s;Black Sails;2014;TV-MA;55;Drama/Adventure;en
s;Planet Earth;2006;TV-PG;50;Documentary;en
s;Rick and Morty;2013;TV-MA;23;Animation/Comedy/Sci-Fi;en
s;Aqua Teen Hunger Force;2000;TV-14;12;Animation/Comedy;en
s;The Venture Bros.;2003;TV-14;23;Animation/Comedy/Action;en
s;Samurai Jack;2001;TV-Y7;23;Animation/Action/Adventure;en
s;Robot Chicken;2005;TV-MA;12;Animation/Comedy;en
s;SpongeBob SquarePants;1999;TV-Y7;23;Animation/Comedy/Family;en
s;Rugrats;1991;TV-Y;23;Animation/Family/Comedy;en
s;Hey Arnold!;1996;TV-Y7;23;Animation/Family/Comedy;en
s;The Fairly OddParents;2001;TV-Y7;23;Animation/Family/Comedy;en
s;Adventure Time;2010;TV-PG;11;Animation/Adventure/Comedy;en
s;Steven Universe;2013;TV-Y7;11;Animation/Family/Fantasy;en
s;Dexter's Laboratory;1996;TV-Y7;23;Animation/Comedy/Family;en
s;Courage the Cowardly Dog;1999;TV-Y7;23;Animation/Comedy/Family;en
m;Hop;2011;PG;95;Animation/Comedy/Family;en
m;Peter Rabbit;2018;PG;95;Animation/Comedy/Family;en
m;Rise of the Guardians;2012;PG;97;Animation/Family/Fantasy;en
m;Ice Age;2002;PG;81;Animation/Family/Comedy;en
m;The Blind Side;2009;PG-13;129;Drama;en
m;Jerry Maguire;1996;R;139;Comedy/Drama/Romance;en
m;Any Given Sunday;1999;R;162;Drama;en
m;Rudy;1993;PG;114;Drama;en
m;Brooklyn;2015;PG-13;112;Drama/Romance;en
m;Once;2007;R;85;Drama/Music/Romance;en
m;The Commitments;1991;R;118;Comedy/Drama/Music;en
m;Space Jam;1996;PG;88;Animation/Comedy/Family;en
m;Coach Carter;2005;PG-13;136;Drama;en
m;Glory Road;2006;PG;118;Drama;en
m;White Men Can't Jump;1992;R;115;Comedy/Drama;en
m;The Big Sick;2017;R;120;Comedy/Drama/Romance;en
s;Ramy;2019;TV-MA;0;Comedy/Drama;en
m;Wadjda;2012;PG;98;Drama;ar
m;Persepolis;2007;PG-13;96;Animation/Drama;fr
m;The Prince of Egypt;1998;PG;99;Animation/Family/Fantasy;en
m;The Ten Commandments;1956;G;220;Drama/History;en
m;Fiddler on the Roof;1971;G;181;Drama/Music;en
m;Jojo Rabbit;2019;PG-13;108;Comedy/Drama/War;en
s;Unorthodox;2020;TV-MA;0;Drama;de
m;Ben-Hur;1959;G;212;Drama/History/Adventure;en
m;Easter Parade;1948;G;103;Comedy/Music/Romance;en
m;The Book of Life;2014;PG;95;Animation/Adventure/Family;en
m;Frida;2002;R;123;Drama/Romance;en
m;Minari;2020;PG-13;115;Drama;ko
m;The Joy Luck Club;1993;R;139;Drama;en
m;Brave;2012;PG;93;Animation/Adventure/Family;en
m;Terms of Endearment;1983;PG;132;Comedy/Drama;en
m;Mrs. Doubtfire;1993;PG-13;125;Comedy/Drama/Family;en
m;Field of Dreams;1989;PG;107;Drama/Fantasy;en
m;Big Fish;2003;PG-13;125;Drama/Fantasy/Adventure;en
m;Harriet;2019;PG-13;125;Drama/History;en
m;Bend It Like Beckham;2002;PG-13;112;Comedy/Drama/Romance;en
m;Escape to Victory;1981;PG;116;Drama/War;en
m;Goal!;2005;PG;118;Drama;en
s;Welcome to Wrexham;2022;;0;Documentary;en
m;Chariots of Fire;1981;PG;123;Drama/History;en
m;Cool Runnings;1993;PG;98;Comedy/Family;en
m;Race;2016;PG-13;134;Drama/History;en
m;Eddie the Eagle;2016;PG-13;106;Comedy/Drama;en
m;Miracle;2004;PG;135;Drama/History;en
m;Born on the Fourth of July;1989;R;145;Drama/War;en
m;Hamilton;2020;PG-13;160;Drama/History/Music;en
m;The Patriot;2000;R;165;Drama/War/History;en
m;The Meg;2018;PG-13;113;Action/Sci-Fi/Horror;en
m;The Shallows;2016;PG-13;87;Horror/Thriller;en
m;Deep Blue Sea;1999;R;105;Action/Horror/Sci-Fi;en
m;Jaws 2;1978;PG;116;Adventure/Horror;en
m;Practical Magic;1998;PG-13;104;Comedy/Fantasy/Romance;en
m;American Sniper;2014;R;133;Drama/War;en
m;Smoke Signals;1998;PG-13;89;Comedy/Drama;en
s;Reservation Dogs;2021;TV-MA;0;Comedy/Drama;en
m;Dances with Wolves;1990;PG-13;181;Western/Drama/Adventure;en
m;Wind River;2017;R;107;Crime/Drama/Mystery;en
m;Prey;2022;R;99;Action/Horror/Sci-Fi;en
m;Eight Crazy Nights;2002;PG-13;76;Animation/Comedy/Music;en
m;The Night Before;2015;R;101;Comedy;en
m;The Hebrew Hammer;2003;R;85;Comedy;en
m;A Rugrats Chanukah;1996;;0;Animation/Family;en
s;The O.C.;2003;;0;Drama;en
s;The Marvelous Mrs. Maisel;2017;TV-MA;0;Comedy/Drama;en
m;A Serious Man;2009;R;106;Comedy/Drama;en
m;Krampus;2015;PG-13;98;Comedy/Fantasy/Horror;en
m;Violent Night;2022;R;112;Action/Comedy/Thriller;en
m;Silent Night, Deadly Night;1984;R;85;Horror;en
m;Snowpiercer;2013;R;126;Sci-Fi/Action/Thriller;en
m;Knives Out;2019;PG-13;130;Comedy/Crime/Mystery;en
m;Zodiac;2007;R;157;Crime/Mystery/Thriller;en
m;Gosford Park;2001;R;137;Drama/Mystery;en
s;Over the Garden Wall;2014;TV-PG;0;Animation/Family/Fantasy;en
m;The Shining;1980;R;146;Horror/Thriller;en
m;The Thing;1982;R;109;Horror/Sci-Fi/Mystery;en
m;The Hateful Eight;2015;R;168;Crime/Drama/Western;en
m;Misery;1990;R;107;Drama/Thriller;en
m;Doctor Zhivago;1965;PG-13;197;Drama/Romance/War;en
m;The Sandlot;1993;PG;101;Comedy/Family;en
m;A League of Their Own;1992;PG;128;Comedy/Drama;en
m;Bull Durham;1988;R;108;Comedy/Romance;en
m;Good Will Hunting;1997;R;126;Drama/Romance;en
m;Bambi;1942;G;70;Animation/Family;en
m;The Secret Garden;1993;G;101;Drama/Family/Fantasy;en
m;Charlotte's Web;2006;G;97;Comedy/Drama/Family;en
m;Before Sunset;2004;R;80;Drama/Romance;en
m;Sleepaway Camp;1983;R;84;Horror;en
m;The Burning;1981;R;91;Horror;en
m;I Know What You Did Last Summer;1997;R;100;Horror/Mystery/Thriller;en
m;The Beach;2000;R;119;Adventure/Drama;en
m;Lilo & Stitch;2002;PG;85;Animation/Family/Sci-Fi;en
m;Big Night;1996;R;109;Comedy/Drama;en
m;Paddington;2014;PG;95;Comedy/Family;en
m;The Peanuts Movie;2015;G;88;Animation/Family;en
s;Mirzapur;2018;TV-MA;0;Crime/Drama/Thriller;hi
s;The Family Man;2019;TV-MA;0;Action/Drama/Thriller;hi
s;Scam 1992;2020;TV-MA;0;Crime/Drama;hi
s;Panchayat;2020;TV-14;0;Comedy/Drama;hi
m;RRR;2022;;182;Action/Drama;te
m;Baahubali: The Beginning;2015;;159;Action/Drama/Fantasy;te
m;KGF: Chapter 2;2022;;168;Action/Crime/Drama;kn
m;Vikram;2022;;175;Action/Thriller;ta
m;Pushpa: The Rise;2021;;179;Action/Crime/Drama;te
m;An American Tail;1986;G;80;Animation/Family;en
m;They Shall Not Grow Old;2018;R;99;Documentary/History/War;en
m;Restrepo;2010;R;93;Documentary/War;en
m;Hearts and Minds;1974;R;112;Documentary/War;en
s;The War;2007;TV-14;0;Documentary/History/War;en
m;The Best Years of Our Lives;1946;;172;Drama/Romance/War;en
m;Coming Home;1978;R;127;Drama/Romance/War;en
m;First Blood;1982;R;93;Action/Adventure/Thriller;en
m;Rumble: The Indians Who Rocked the World;2017;;103;Documentary/Music/History;en
m;Reel Injun;2009;;88;Documentary/History;en
m;Mankiller;2017;;92;Documentary;en
m;Dawnland;2018;;87;Documentary;en
m;Snow White and the Seven Dwarfs;1937;G;83;Animation/Family/Fantasy;en
m;The Mask;1994;PG-13;101;Comedy/Fantasy;en
m;Rush Hour;1998;PG-13;98;Action/Comedy;en
m;Wedding Crashers;2005;R;119;Comedy/Romance;en
m;Shakespeare in Love;1998;R;123;Comedy/Drama/Romance;en
m;The English Patient;1996;R;162;Drama/Romance/War;en
m;City Slickers;1991;PG-13;114;Comedy/Western;en
m;Dolores Claiborne;1995;R;132;Drama/Thriller;en
m;Rio;2011;G;96;Animation/Family/Comedy;en
m;Horton Hears a Who!;2008;G;86;Animation/Family/Comedy;en
m;Robots;2005;PG;91;Animation/Family/Comedy;en
m;Ferdinand;2017;PG;108;Animation/Family/Comedy;en
m;Epic;2013;PG;102;Animation/Family/Fantasy;en
m;Spies in Disguise;2019;PG;102;Animation/Family/Comedy;en
m;Spider-Man: Across the Spider-Verse;2023;PG;140;Animation/Action/Adventure;en
m;The Mitchells vs. the Machines;2021;PG;114;Animation/Family/Comedy;en
m;Surf's Up;2007;PG;85;Animation/Family/Comedy;en
m;KPop Demon Hunters;2025;PG;100;Animation/Fantasy/Music;en
m;Chicken Run;2000;G;84;Animation/Family/Comedy;en
m;Wallace & Gromit: The Curse of the Were-Rabbit;2005;G;85;Animation/Family/Comedy;en
m;Shaun the Sheep Movie;2015;PG;85;Animation/Family/Comedy;en
m;Early Man;2018;PG;89;Animation/Family/Comedy;en
m;Flushed Away;2006;PG;85;Animation/Family/Comedy;en
m;The Pirates! In an Adventure with Scientists!;2012;PG;88;Animation/Family/Comedy;en
m;Wallace & Gromit: Vengeance Most Fowl;2024;PG;79;Animation/Family/Comedy;en
m;Throne of Blood;1957;;110;Drama;ja
m;Ran;1985;R;162;Drama/War;ja
m;Yojimbo;1961;;110;Action/Drama;ja
m;High and Low;1963;;143;Crime/Thriller;ja
s;Fullmetal Alchemist: Brotherhood;2009;TV-14;24;Animation/Action/Drama;ja
s;Death Note;2006;TV-14;23;Animation/Mystery/Crime;ja
s;Neon Genesis Evangelion;1995;TV-14;24;Animation/Sci-Fi/Drama;ja
s;Naruto;2002;TV-PG;23;Animation/Action/Adventure;ja
s;Code Geass: Lelouch of the Rebellion;2006;TV-14;24;Animation/Sci-Fi/Action;ja
s;Hunter x Hunter;2011;TV-14;23;Animation/Action/Adventure;ja
s;Mobile Suit Gundam;1979;TV-14;24;Animation/Sci-Fi/Action;ja
s;Gintama;2006;TV-14;24;Animation/Comedy/Action;ja
s;Konosuba;2016;TV-14;24;Animation/Comedy/Fantasy;ja
s;The Disastrous Life of Saiki K.;2016;TV-14;24;Animation/Comedy;ja
s;Kaguya-sama: Love Is War;2019;TV-14;24;Animation/Comedy/Romance;ja
s;Nichijou;2011;TV-PG;24;Animation/Comedy;ja
s;Violet Evergarden;2018;TV-14;24;Animation/Drama/Fantasy;ja
s;Your Lie in April;2014;TV-14;23;Animation/Drama/Romance;ja
s;Clannad;2007;TV-14;24;Animation/Drama/Romance;ja
s;March Comes in Like a Lion;2016;TV-14;25;Animation/Drama;ja
s;Monster;2004;TV-MA;24;Animation/Mystery/Thriller;ja
s;Paranoia Agent;2004;TV-MA;25;Animation/Mystery/Thriller;ja
s;Erased;2016;TV-14;23;Animation/Mystery/Thriller;ja
s;Psycho-Pass;2012;TV-MA;23;Animation/Sci-Fi/Thriller;ja
s;Ghost in the Shell: Stand Alone Complex;2002;TV-MA;24;Animation/Sci-Fi/Mystery;ja
s;Haikyu!!;2014;TV-14;24;Animation/Comedy/Drama;ja
s;Slam Dunk;1993;TV-14;24;Animation/Comedy/Drama;ja
s;Kuroko's Basketball;2012;TV-14;24;Animation/Comedy/Drama;ja
s;Yuri!!! on Ice;2016;TV-14;23;Animation/Drama/Romance;ja
s;Ace of Diamond;2013;TV-14;24;Animation/Comedy/Drama;ja
s;Hajime no Ippo;2000;TV-14;24;Animation/Comedy/Drama;ja
m;Weathering with You;2019;PG-13;112;Animation/Romance/Drama;ja
m;Perfect Blue;1997;R;81;Animation/Thriller/Mystery;ja
m;The Book of Life;2014;PG;95;Animation/Adventure/Comedy;en
m;Frida;2002;R;123;Drama/History;en
m;Like Water for Chocolate;1992;R;123;Drama/Romance/Fantasy;es
m;Spectre;2015;PG-13;148;Action/Adventure/Thriller;en
m;Amores Perros;2000;R;154;Drama/Thriller;es
m;Y Tu Mamá También;2001;R;106;Drama/Romance;es
m;Midnight in Paris;2011;PG-13;94;Comedy/Fantasy/Romance;en
m;The Intouchables;2011;R;112;Comedy/Drama;fr
m;Les Misérables;2019;R;102;Crime/Drama;fr
m;Amour;2012;PG-13;127;Drama/Romance;fr
m;La Haine;1995;;98;Drama/Crime;fr
m;Scott Pilgrim vs. the World;2010;PG-13;112;Action/Comedy/Romance;en
m;Room;2015;R;118;Drama/Thriller;en
m;Incendies;2010;R;131;Drama/Mystery;fr
m;Goon;2011;R;92;Comedy/Sport;en
m;The Sweet Hereafter;1997;R;112;Drama;en
s;Call My Agent!;2015;TV-MA;45;Comedy/Drama;fr;nf
s;Letterkenny;2016;TV-MA;25;Comedy;en
s;Trailer Park Boys;2001;TV-MA;25;Comedy;en
s;Anne with an E;2017;TV-PG;45;Drama/Family;en;nf
s;Kim's Convenience;2016;TV-PG;22;Comedy;en;nf
s;Orphan Black;2013;TV-MA;45;Sci-Fi/Drama/Thriller;en
m;Sholay;1975;;204;Action/Adventure;hi
m;Barfi!;2012;;151;Comedy/Romance;hi
m;Queen;2013;;146;Comedy/Drama;hi
m;Kal Ho Naa Ho;2003;;186;Drama/Romance;hi
m;Lagaan;2001;;224;Drama;hi
m;Yeh Jawaani Hai Deewani;2013;;160;Romance/Comedy;hi
m;The Message;1976;PG;178;Drama/History;en
m;Lion of the Desert;1981;PG;173;War/Drama;en
m;Capernaum;2018;R;126;Drama;ar
m;Theeb;2014;;100;Drama/Adventure;ar
m;Yomeddine;2018;;97;Drama;ar
m;Tokyo Story;1953;;136;Drama;ja
m;Departures;2008;PG-13;130;Drama;ja
s;Shogun;2024;TV-MA;60;Drama/History;en
s;Midnight Diner;2009;;25;Drama;ja
`;

const LISTS = `
super-bowl: Remember the Titans | Friday Night Lights | The Blind Side | Jerry Maguire | Any Given Sunday | Rudy
mlk-day: Selma | Hidden Figures | Just Mercy | Malcolm X | Green Book | When They See Us
lunar-new-year: Crouching Tiger, Hidden Dragon | Parasite | Squid Game | Crash Landing on You | Reply 1988 | Goblin
anti-valentines: Eternal Sunshine of the Spotless Mind | Gone Girl | How to Lose a Guy in 10 Days | Anyone But You | Heathers | When Harry Met Sally...
womens-history: Hidden Figures | Little Women | Erin Brockovich | Thelma & Louise | Barbie | Lady Bird | The Queen's Gambit | The Handmaid's Tale | Mare of Easttown
st-patricks: The Banshees of Inisherin | In Bruges | Derry Girls | Brooklyn | Once | The Commitments
march-madness: Hoosiers | Space Jam | Coach Carter | Glory Road | White Men Can't Jump | The Last Dance
ramadan: The Message | Lion of the Desert | The Big Sick | Ramy
passover: The Prince of Egypt | The Ten Commandments | Fiddler on the Roof | Schindler's List | Jojo Rabbit | Unorthodox
easter: Hop | Peter Rabbit | Rise of the Guardians | Easter Parade | Ben-Hur | The Ten Commandments
easter-family: Hop | Peter Rabbit | Rise of the Guardians | Zootopia | Babe
earth-month: Our Planet | Planet Earth | Planet Earth II | Blue Planet II | Earth | My Octopus Teacher | Chimpanzee | March of the Penguins
cinco-de-mayo: Coco | Roma | Y tu mamá también | The Book of Life | Frida
may-the-fourth: Star Wars | The Empire Strikes Back | Return of the Jedi | Star Wars: Episode I - The Phantom Menace | Star Wars: The Force Awakens | Rogue One: A Star Wars Story
may-the-fourth-series: Star Wars: The Clone Wars | Star Wars Rebels | The Mandalorian | Andor | Ahsoka
aapi-heritage: Crazy Rich Asians | Everything Everywhere All at Once | Beef | Past Lives | Minari | Never Have I Ever
mothers-day: Lady Bird | Mamma Mia! | Gilmore Girls | Little Women | Terms of Endearment | Brave | The Joy Luck Club
memorial-day: Saving Private Ryan | 1917 | Dunkirk | Hacksaw Ridge | Band of Brothers | All Quiet on the Western Front | Apocalypse Now | The Hurt Locker
fathers-day: Finding Nemo | The Pursuit of Happyness | Field of Dreams | Big Fish | Mrs. Doubtfire | This Is Us
juneteenth: 12 Years a Slave | Harriet | Selma | Just Mercy | When They See Us | Malcolm X
world-cup: Ted Lasso | Bend It Like Beckham | Escape to Victory | Goal! | Welcome to Wrexham
olympics: Chariots of Fire | Cool Runnings | Race | I, Tonya | Eddie the Eagle | Miracle
fourth-of-july: Independence Day | Jaws | Top Gun: Maverick | Hamilton | The Patriot | Born on the Fourth of July
shark-week: Jaws | The Meg | The Shallows | Deep Blue Sea | Jaws 2
labor-day: Breaking Bad | The Wire | Chernobyl | Succession | Band of Brothers | The Sopranos | Better Call Saul
cozy-autumn: Gilmore Girls | You've Got Mail | Practical Magic | When Harry Met Sally... | Dead Poets Society | Little Women | Pride & Prejudice
fall-mysteries: Knives Out | Gone Girl | Zodiac | Gosford Park | Broadchurch
fall-comfort: Gilmore Girls | Parks and Recreation | Friends | Brooklyn Nine-Nine | The Office | Ted Lasso
fall-romance: You've Got Mail | When Harry Met Sally... | Practical Magic | Pride & Prejudice | Little Women
fall-family: Fantastic Mr. Fox | Coraline | Hotel Transylvania | Casper | Over the Garden Wall
winter-cabin: The Shining | The Thing | The Hateful Eight | Misery | Fargo
winter-romance: Eternal Sunshine of the Spotless Mind | Brokeback Mountain | Doctor Zhivago | Titanic | Frozen
winter-epics: The Godfather | The Godfather Part II | Lawrence of Arabia | Oppenheimer | The Lord of the Rings: The Return of the King
spring-romcoms: When Harry Met Sally... | You've Got Mail | Crazy Rich Asians | Notting Hill | 10 Things I Hate About You
spring-baseball: Field of Dreams | Moneyball | The Sandlot | A League of Their Own | Bull Durham
spring-fresh-starts: Lady Bird | Little Miss Sunshine | Good Will Hunting | Juno | Boyhood
spring-family: Bambi | The Secret Garden | Babe | Peter Rabbit | Charlotte's Web
summer-romance: Dirty Dancing | Mamma Mia! | Call Me by Your Name | Before Sunset | Crazy Rich Asians
summer-slashers: Friday the 13th | Sleepaway Camp | The Burning | I Know What You Did Last Summer
summer-escapes: The Beach | Mamma Mia! | Cast Away | Jurassic Park | Moana
summer-family: Finding Nemo | Moana | Lilo & Stitch | The Sandlot
thanksgiving-feast: Julie & Julia | Ratatouille | Chef | Big Night
thanksgiving-football: Rudy | Friday Night Lights | The Blind Side | Remember the Titans
black-friday-stay-home: Home Alone | Elf | Knives Out | The Princess Bride | Back to the Future | Paddington 2 | The Holiday | The Office | Parks and Recreation | Schitt's Creek | Ted Lasso
thanksgiving-family: Free Birds | Hotel Transylvania | Paddington | The Peanuts Movie | Charlotte's Web
diwali-classics: 3 Idiots | Dangal | Lagaan: Once Upon a Time in India | Dilwale Dulhania Le Jayenge | Zindagi Na Milegi Dobara
diwali-series: Sacred Games | Mirzapur | The Family Man | Scam 1992 | Panchayat
diwali-south: RRR | Baahubali: The Beginning | KGF: Chapter 2 | Vikram | Pushpa: The Rise
hanukkah-family: The Prince of Egypt | An American Tail | A Rugrats Chanukah | Fiddler on the Roof
hanukkah-voices: The Marvelous Mrs. Maisel | Unorthodox | A Serious Man | Fiddler on the Roof
veterans-docs: They Shall Not Grow Old | Restrepo | Hearts and Minds | The War
veterans-homecoming: The Best Years of Our Lives | Coming Home | First Blood | American Sniper | The Hurt Locker
native-docs: Rumble: The Indians Who Rocked the World | Reel Injun | Mankiller | Dawnland
veterans-day: Saving Private Ryan | Band of Brothers | American Sniper | Hacksaw Ridge | The Hurt Locker | Full Metal Jacket | 1917
native-heritage: Killers of the Flower Moon | Reservation Dogs | Smoke Signals | Dances with Wolves | Wind River | Prey
diwali: 3 Idiots | Dangal | Lagaan: Once Upon a Time in India | Dilwale Dulhania Le Jayenge | Zindagi Na Milegi Dobara | Jawan | Sacred Games
hanukkah: Eight Crazy Nights | The Night Before | An American Tail | The Hebrew Hammer | A Rugrats Chanukah | The O.C.
christmas-twisted: Black Christmas | Gremlins | Krampus | Violent Night | Die Hard | Silent Night, Deadly Night
snow-days: Fargo | The Revenant | Snowpiercer | Groundhog Day | Frozen | Klaus
snow-days-family: Frozen | The Polar Express | Home Alone | Klaus | Ice Age | Arthur Christmas
halloween: Hocus Pocus | Halloween | Trick 'r Treat | Beetlejuice | Ghostbusters | Hubie Halloween | The Nightmare Before Christmas | Coraline
halloween-family: Hocus Pocus | The Nightmare Before Christmas | Coraline | Casper | Monster House | Hotel Transylvania | ParaNorman | Frankenweenie
halloween-supernatural: The Conjuring | Insidious | The Exorcist | Hereditary | The Haunting of Hill House | Poltergeist | Sinister
thanksgiving: Planes, Trains and Automobiles | Home for the Holidays | Pieces of April | Thanksgiving | Addams Family Values | Free Birds
christmas: Home Alone | Elf | Love Actually | Die Hard | National Lampoon's Christmas Vacation | It's a Wonderful Life | The Polar Express | A Christmas Story | Klaus | The Holiday
christmas-all: Home Alone | Elf | Love Actually | Die Hard | National Lampoon's Christmas Vacation | It's a Wonderful Life | The Polar Express | A Christmas Story | Klaus | The Holiday
christmas-family: The Polar Express | Elf | Klaus | Arthur Christmas | The Muppet Christmas Carol | How the Grinch Stole Christmas | Home Alone
christmas-romance: Love Actually | The Holiday | While You Were Sleeping | Last Christmas | Serendipity | The Family Stone
new-year: When Harry Met Sally... | New Year's Eve | About Time | 200 Cigarettes | Trading Places | The Poseidon Adventure
valentines: The Notebook | Pride & Prejudice | La La Land | Notting Hill | Before Sunrise | Crazy Rich Asians | Titanic
black-history: Selma | Hidden Figures | 12 Years a Slave | Malcolm X | Just Mercy | When They See Us
awards-season: Anora | Oppenheimer | Everything Everywhere All at Once | CODA | Nomadland | Parasite | Green Book | Moonlight | Spotlight | Argo
spring-road-trips: Little Miss Sunshine | Thelma & Louise | Planes, Trains and Automobiles | Due Date | We're the Millers | Green Book | Nebraska | National Lampoon's Vacation
pride: Moonlight | Brokeback Mountain | Call Me by Your Name | Carol | Love, Simon | Heartstopper | Milk | Portrait of a Lady on Fire
summer: Jurassic Park | Jaws | Top Gun: Maverick | Independence Day | Mad Max: Fury Road | Avengers: Endgame | Barbie
summer-camp: Wet Hot American Summer | The Parent Trap | Moonrise Kingdom | Dirty Dancing | Call Me by Your Name | Luca | Jaws
back-to-school: Mean Girls | The Breakfast Club | Ferris Bueller's Day Off | School of Rock | Clueless | Superbad | Matilda | Inside Out | Diary of a Wimpy Kid | Wonder
hispanic-heritage: Roma | Pan's Labyrinth | Y tu mamá también | Money Heist | Society of the Snow | Elite | The Secret in Their Eyes
superhero: The Dark Knight | Avengers: Endgame | Spider-Man: Into the Spider-Verse | Black Panther | The Incredibles | The Boys | Logan
animated: Spirited Away | Toy Story | Spider-Man: Into the Spider-Verse | Inside Out | Coco | Arcane | Avatar: The Last Airbender | Bluey
romance: The Notebook | Pride & Prejudice | Before Sunrise | Titanic | Bridgerton | Past Lives | Call Me by Your Name
rom-com: When Harry Met Sally... | Crazy Rich Asians | Notting Hill | 10 Things I Hate About You | Clueless | Pretty Woman | Anyone But You | How to Lose a Guy in 10 Days
mind-bending-scifi: Inception | Interstellar | The Matrix | Arrival | Dark | Severance | Primer | Tenet
true-crime: Making a Murderer | The Jinx | Tiger King | Wild Wild Country | Don't F**k with Cats: Hunting an Internet Killer
true-story: The Social Network | Catch Me If You Can | Apollo 13 | The Wolf of Wall Street | Chernobyl | Schindler's List | Hidden Figures | Moneyball
anime: Spirited Away | Your Name. | Attack on Titan | Demon Slayer: Kimetsu no Yaiba | Jujutsu Kaisen | Frieren: Beyond Journey's End | Spy x Family | Cowboy Bebop | Akira
anime-action: Attack on Titan | Demon Slayer: Kimetsu no Yaiba | Jujutsu Kaisen | Cowboy Bebop | Akira | One Piece | Chainsaw Man
anime-fantasy: Frieren: Beyond Journey's End | Spirited Away | Howl's Moving Castle | Mushoku Tensei: Jobless Reincarnation | Re:ZERO -Starting Life in Another World- | Princess Mononoke | That Time I Got Reincarnated as a Slime
anime-essentials: Fullmetal Alchemist: Brotherhood | Death Note | Cowboy Bebop | Neon Genesis Evangelion | Naruto | Code Geass: Lelouch of the Rebellion | Hunter x Hunter | Spirited Away | Your Name. | Akira
anime-scifi: Cowboy Bebop | Neon Genesis Evangelion | Code Geass: Lelouch of the Rebellion | Akira | Ghost in the Shell | Mobile Suit Gundam
anime-comedy: Spy x Family | Gintama | Konosuba | The Disastrous Life of Saiki K. | Kaguya-sama: Love Is War | Nichijou
anime-drama: Violet Evergarden | Your Lie in April | A Silent Voice | Your Name. | Clannad | March Comes in Like a Lion
anime-mystery: Death Note | Monster | Paranoia Agent | Erased | Psycho-Pass | Ghost in the Shell: Stand Alone Complex
anime-sports: Haikyu!! | Slam Dunk | Kuroko's Basketball | Yuri!!! on Ice | Ace of Diamond | Hajime no Ippo
anime-films: Spirited Away | Your Name. | Akira | Princess Mononoke | Weathering with You | A Silent Voice | Ghost in the Shell | Perfect Blue
anime-slice: My Neighbor Totoro | Kiki's Delivery Service | A Silent Voice | Whisper of the Heart | K-On! | Barakamon
kids-family: Bluey | Toy Story | Paddington 2 | Finding Nemo | Frozen | The Lion King | Encanto | Moana
documentaries: Free Solo | Planet Earth II | Won't You Be My Neighbor? | My Octopus Teacher | Jiro Dreams of Sushi | Man on Wire | The Last Dance
stand-up: Dave Chappelle: Sticks & Stones | Bo Burnham: Inside | Hannah Gadsby: Nanette | Ali Wong: Baby Cobra | John Mulaney: Kid Gorgeous at Radio City | Eddie Murphy: Raw
limited-series: Chernobyl | The Queen's Gambit | Band of Brothers | Mare of Easttown | Adolescence | Baby Reindeer | Beef | When They See Us
heist: Ocean's Eleven | Heat | Money Heist | Inside Man | Baby Driver | The Italian Job | Lupin | Logan Lucky
spy: Casino Royale | Mission: Impossible - Fallout | The Bourne Identity | Tinker Tailor Soldier Spy | Slow Horses | The Americans | Kingsman: The Secret Service | Mr. & Mrs. Smith
disaster: Twister | The Day After Tomorrow | San Andreas | 2012 | Armageddon | Deep Impact | The Impossible | Twisters
survival: Cast Away | The Martian | 127 Hours | The Revenant | Life of Pi | Society of the Snow | Yellowjackets
martial-arts: Enter the Dragon | Crouching Tiger, Hidden Dragon | The Raid | Kill Bill: Vol. 1 | Cobra Kai | Kung Fu Panda | Everything Everywhere All at Once
westerns: The Good, the Bad and the Ugly | Unforgiven | True Grit | Django Unchained | Yellowstone | 3:10 to Yuma | Butch Cassidy and the Sundance Kid
war: Saving Private Ryan | 1917 | Dunkirk | Apocalypse Now | Band of Brothers | Full Metal Jacket | Hacksaw Ridge | All Quiet on the Western Front
sports-dramas: Rocky | Remember the Titans | Moneyball | Creed | Ford v Ferrari | Friday Night Lights | Ted Lasso | Hoosiers
musicals: The Sound of Music | La La Land | The Greatest Showman | Mamma Mia! | Les Misérables | Grease | Wicked | Singin' in the Rain | Encanto
slasher: Halloween | Scream | A Nightmare on Elm Street | Friday the 13th | The Texas Chain Saw Massacre | X | Black Christmas
supernatural-horror: The Conjuring | Insidious | The Exorcist | Hereditary | The Ring | Sinister | It Follows | Talk to Me
psych-thrillers: Gone Girl | Black Swan | Shutter Island | Prisoners | Se7en | Memento | You | The Silence of the Lambs
space: Interstellar | The Martian | Gravity | 2001: A Space Odyssey | Alien | Apollo 13 | The Expanse | For All Mankind | Ad Astra
time-travel: Back to the Future | Looper | Groundhog Day | About Time | Dark | Edge of Tomorrow | 12 Monkeys | Doctor Who
dystopian: Children of Men | The Hunger Games | Mad Max: Fury Road | Blade Runner 2049 | The Handmaid's Tale | Squid Game | Black Mirror | The Last of Us
cyberpunk: Blade Runner | Ghost in the Shell | The Matrix | Akira | Cyberpunk: Edgerunners | Altered Carbon | Blade Runner 2049 | Upgrade
fantasy-epics: The Lord of the Rings: The Fellowship of the Ring | The Lord of the Rings: The Two Towers | The Lord of the Rings: The Return of the King | Game of Thrones | House of the Dragon | Willow
period-dramas: Pride & Prejudice | Downton Abbey | Bridgerton | The Crown | Little Women | Sense and Sensibility | Emma. | Peaky Blinders
legal: To Kill a Mockingbird | A Few Good Men | 12 Angry Men | Erin Brockovich | Suits | Better Call Saul | My Cousin Vinny | Anatomy of a Fall
medical: Grey's Anatomy | ER | House | Scrubs | The Pitt | The Good Doctor | Patch Adams
political: All the President's Men | House of Cards | Veep | Spotlight | The Post | Vice | Conclave
coming-of-age: Lady Bird | Boyhood | Stand by Me | The Perks of Being a Wallflower | Eighth Grade | Moonlight | Sex Education | Never Have I Ever | Booksmart
teen: Mean Girls | Clueless | 10 Things I Hate About You | Euphoria | Stranger Things | Booksmart | Superbad | Heartstopper
workplace-comedy: The Office | Parks and Recreation | Brooklyn Nine-Nine | Abbott Elementary | Office Space | The Devil Wears Prada | The Bear | 30 Rock
dark-comedy: Fargo | In Bruges | The Banshees of Inisherin | Dr. Strangelove or: How I Learned to Stop Worrying and Love the Bomb | Barry | Fleabag | Heathers | The Death of Stalin
satire: Dr. Strangelove or: How I Learned to Stop Worrying and Love the Bomb | Don't Look Up | The Death of Stalin | Triangle of Sadness | Succession | Network | The Truman Show | Idiocracy | The White Lotus
mockumentary: This Is Spinal Tap | What We Do in the Shadows | What We Do in the Shadows#s | The Office | Parks and Recreation | Best in Show | Modern Family | Abbott Elementary
nature-docs: Planet Earth II | Our Planet | Blue Planet II | My Octopus Teacher | March of the Penguins | Earth | Chimpanzee | Born in China
music-docs: Amy | Summer of Soul (...Or, When the Revolution Could Not Be Televised) | Gimme Shelter | Stop Making Sense | Miss Americana | 20 Feet from Stardom | Searching for Sugar Man
food: Chef | Ratatouille | Julie & Julia | Jiro Dreams of Sushi | Chef's Table | Salt Fat Acid Heat | The Bear | Somebody Feed Phil | Cloudy with a Chance of Meatballs | Willy Wonka & the Chocolate Factory
travel: Anthony Bourdain: Parts Unknown | Long Way Round | Somebody Feed Phil | Down to Earth with Zac Efron | The Way | Wild | Eat Pray Love | The Secret Life of Walter Mitty
natgeo: Free Solo | Planet Earth II | My Octopus Teacher | March of the Penguins | Our Planet | Born in China | Chimpanzee | Earth
true-crime-docs: The Keepers | Evil Genius | I'll Be Gone in the Dark | The Vow | Murder Among the Mormons | Making a Murderer | The Jinx
reality-competition: Survivor | The Amazing Race | RuPaul's Drag Race | The Traitors | Love Is Blind | Top Chef | The Great British Bake Off
cooking-competition: The Great British Bake Off | Top Chef | MasterChef | Nailed It! | Chopped | Hell's Kitchen | Kids Baking Championship
k-drama: Squid Game | Crash Landing on You | Extraordinary Attorney Woo | Goblin | Reply 1988 | Vincenzo | Kingdom | Queen of Tears
bollywood: 3 Idiots | Dangal | Lagaan: Once Upon a Time in India | Dilwale Dulhania Le Jayenge | Sacred Games | Zindagi Na Milegi Dobara | Jawan
spanish: Money Heist | Pan's Labyrinth | Roma | Elite | Y tu mamá también | Society of the Snow | The Orphanage | Wild Tales
french: Amélie | Lupin | The Intouchables | Portrait of a Lady on Fire | Anatomy of a Fall | La Haine | Call My Agent! | Titane
japanese-live: Seven Samurai | Shoplifters | Drive My Car | Godzilla Minus One | Alice in Borderland | Perfect Days | Rashomon
british-tv: Sherlock | Fleabag | Broadchurch | Derry Girls | Line of Duty | Peaky Blinders | Doctor Who | Black Mirror
nordic-noir: The Bridge | The Killing | The Girl with the Dragon Tattoo | Trapped | Headhunters | The Chestnut Man | The Keeper of Lost Causes
feel-good: Paddington 2 | Ted Lasso | Schitt's Creek | The Secret Life of Walter Mitty | Little Miss Sunshine | Amélie | The Princess Bride | Chef | Babe
edge-of-seat: Uncut Gems | Sicario | No Country for Old Men | Prisoners | Speed | Mad Max: Fury Road | Mindhunter | Breaking Bad | A Quiet Place
tearjerkers: The Fault in Our Stars | Up | Marley & Me | The Green Mile | Grave of the Fireflies | Manchester by the Sea | This Is Us | Coco | A Monster Calls
cozy: Gilmore Girls | You've Got Mail | Paddington 2 | Chef | Schitt's Creek | Kiki's Delivery Service | Ted Lasso | Abbott Elementary
mind-bending: Inception | Memento | Shutter Island | Eternal Sunshine of the Spotless Mind | Fight Club | The Prestige | Mulholland Drive | Severance | Dark
inspiring: Rocky | Hidden Figures | The Pursuit of Happyness | Remember the Titans | Erin Brockovich | Dead Poets Society | Wonder | The Shawshank Redemption | Ted Lasso
laugh-out-loud: Superbad | Step Brothers | Anchorman: The Legend of Ron Burgundy | Bridesmaids | The Hangover | It's Always Sunny in Philadelphia | Brooklyn Nine-Nine | Airplane!
date-night: Crazy Rich Asians | La La Land | When Harry Met Sally... | About Time | Notting Hill | Before Sunrise | Anyone But You | Past Lives
family-night: Toy Story | Finding Nemo | The Princess Bride | Paddington 2 | Back to the Future | The Incredibles | Moana | E.T. the Extra-Terrestrial
background: Friends | Seinfeld | The Office | Brooklyn Nine-Nine | Parks and Recreation | Modern Family | The Great British Bake Off | How I Met Your Mother
one-night-binge: Baby Reindeer | Adolescence | Beef | The Queen's Gambit | Chernobyl | Mare of Easttown | When They See Us | Band of Brothers
short-sweet: Toy Story | Airplane! | This Is Spinal Tap | The Nightmare Before Christmas | Primer | Fantastic Mr. Fox | Run Lola Run | Stand by Me | Office Space | Best in Show
epic-3h: Oppenheimer | The Godfather Part II | The Lord of the Rings: The Return of the King | Lawrence of Arabia | Seven Samurai | The Irishman | Titanic | Schindler's List | Killers of the Flower Moon
comfort-rewatches: Friends | The Office | Parks and Recreation | Seinfeld | Gilmore Girls | Brooklyn Nine-Nine | How I Met Your Mother | Frasier | The Golden Girls
oscar-winners: Anora | Oppenheimer | Everything Everywhere All at Once | CODA | Nomadland | Parasite | Green Book | The Shape of Water | Moonlight | Spotlight | Birdman or (The Unexpected Virtue of Ignorance) | 12 Years a Slave | Argo | The Artist | The King's Speech | The Hurt Locker | Slumdog Millionaire | No Country for Old Men | The Departed | Million Dollar Baby | The Lord of the Rings: The Return of the King | Chicago | A Beautiful Mind | Gladiator | Titanic | Forrest Gump | Schindler's List | The Silence of the Lambs | The Godfather | Casablanca
festival-favourites: Anora | Anatomy of a Fall | Triangle of Sadness | Titane | Parasite | Shoplifters | The Tree of Life | Amour | Pulp Fiction | Taxi Driver | Apocalypse Now
critically-acclaimed: The Shawshank Redemption | The Godfather | Breaking Bad | The Dark Knight | Pulp Fiction | Spirited Away | The Wire | Schindler's List | 12 Angry Men | GoodFellas
cult-classics: The Big Lebowski | The Rocky Horror Picture Show | Donnie Darko | Office Space | Blade Runner | Heathers | Fight Club | The Room | This Is Spinal Tap
hidden-gems: Coherence | Short Term 12 | Columbus | Paterson | The Station Agent | Hunt for the Wilderpeople | Timecrimes | Frank
classics: Casablanca | Citizen Kane | Singin' in the Rain | 12 Angry Men | Psycho | Vertigo | Seven Samurai | Some Like It Hot | Lawrence of Arabia | Rear Window
70s: The Godfather | Jaws | Star Wars | Taxi Driver | Alien | Rocky | Apocalypse Now | Halloween | Annie Hall
80s: Back to the Future | The Breakfast Club | E.T. the Extra-Terrestrial | Raiders of the Lost Ark | Ghostbusters | Die Hard | The Empire Strikes Back | Top Gun | The Golden Girls | Cheers
90s: Pulp Fiction | The Shawshank Redemption | Jurassic Park | Titanic | The Matrix | Forrest Gump | Toy Story | Friends | Seinfeld | GoodFellas
2000s: The Dark Knight | Gladiator | The Lord of the Rings: The Fellowship of the Ring | Finding Nemo | The Departed | The Office | Breaking Bad | The Wire | Mean Girls | Spirited Away
2010s: Inception | Parasite | Get Out | Mad Max: Fury Road | Avengers: Endgame | Game of Thrones | Stranger Things | La La Land | Interstellar | Fleabag
mcu: Iron Man | The Avengers | Captain America: The Winter Soldier | Guardians of the Galaxy | Thor: Ragnarok | Black Panther | Avengers: Infinity War | Avengers: Endgame | WandaVision | Loki
dc: The Dark Knight | Batman Begins | Wonder Woman | The Batman | Joker | Man of Steel | Aquaman
dc-tv: Arrow | The Flash | Supergirl | DC's Legends of Tomorrow | Peacemaker | Batman: The Animated Series
star-wars-tv: Star Wars: The Clone Wars | Star Wars Rebels | The Mandalorian | Andor | Ahsoka
star-wars: Star Wars | The Empire Strikes Back | Return of the Jedi | Star Wars: Episode I - The Phantom Menace | Star Wars: The Force Awakens | Rogue One: A Star Wars Story
wizarding-world: Harry Potter and the Philosopher's Stone | Harry Potter and the Chamber of Secrets | Harry Potter and the Prisoner of Azkaban | Harry Potter and the Goblet of Fire | Harry Potter and the Order of the Phoenix | Harry Potter and the Half-Blood Prince | Fantastic Beasts and Where to Find Them
james-bond: Dr. No | From Russia with Love | Goldfinger | GoldenEye | Casino Royale | Skyfall | No Time to Die
fast-furious: The Fast and the Furious | 2 Fast 2 Furious | Fast Five | Fast & Furious 6 | Furious 7 | Fast X
middle-earth: The Lord of the Rings: The Fellowship of the Ring | The Lord of the Rings: The Two Towers | The Lord of the Rings: The Return of the King | The Hobbit: An Unexpected Journey | The Hobbit: The Desolation of Smaug | The Hobbit: The Battle of the Five Armies
mission-impossible: Mission: Impossible | Mission: Impossible II | Mission: Impossible III | Mission: Impossible - Ghost Protocol | Mission: Impossible - Rogue Nation | Mission: Impossible - Fallout
jurassic: Jurassic Park | The Lost World: Jurassic Park | Jurassic Park III | Jurassic World | Jurassic World: Fallen Kingdom
toy-story: Toy Story | Toy Story 2 | Toy Story 3 | Toy Story 4
john-wick: John Wick | John Wick: Chapter 2 | John Wick: Chapter 3 - Parabellum | John Wick: Chapter 4
indiana-jones: Raiders of the Lost Ark | Indiana Jones and the Temple of Doom | Indiana Jones and the Last Crusade | Indiana Jones and the Kingdom of the Crystal Skull | Indiana Jones and the Dial of Destiny
a24: Everything Everywhere All at Once | Moonlight | Lady Bird | Hereditary | Midsommar | Uncut Gems | Past Lives | The Lighthouse | Ex Machina
ghibli: Spirited Away | My Neighbor Totoro | Princess Mononoke | Howl's Moving Castle | Kiki's Delivery Service | Ponyo | The Boy and the Heron | Castle in the Sky
pixar: Toy Story | Finding Nemo | Up | Inside Out | Coco | Ratatouille | WALL·E | The Incredibles | Monsters, Inc.
marvel-studios: Iron Man | The Avengers | Guardians of the Galaxy | Black Panther | Avengers: Infinity War | Avengers: Endgame | Thor: Ragnarok | Spider-Man: No Way Home
lucasfilm: Star Wars | The Empire Strikes Back | Raiders of the Lost Ark | Indiana Jones and the Last Crusade | Rogue One: A Star Wars Story | Star Wars: The Force Awakens | Willow | Return of the Jedi
blumhouse: Get Out | The Invisible Man | Insidious | Sinister | Paranormal Activity | M3GAN | Five Nights at Freddy's | The Purge
disney-animation: Frozen | Moana | Encanto | The Lion King | Zootopia | Tangled | Beauty and the Beast | Aladdin
dreamworks: Shrek | Shrek 2 | How to Train Your Dragon | Kung Fu Panda | The Wild Robot | Madagascar | Puss in Boots: The Last Wish
hbo-prestige: The Sopranos | The Wire | Succession | Game of Thrones | Chernobyl | The Last of Us | Six Feet Under | True Detective | Band of Brothers | The White Lotus | Barry
neon: Parasite | Anora | Portrait of a Lady on Fire | I, Tonya | Longlegs | Triangle of Sadness | Anatomy of a Fall | Titane
neon-hits: Parasite | Anora | Portrait of a Lady on Fire | I, Tonya | Longlegs | Triangle of Sadness | Anatomy of a Fall | Titane
warner: The Dark Knight | Inception | The Matrix | Harry Potter and the Philosopher's Stone | Gravity | Joker | Barbie | Dune
universal: Jurassic Park | Back to the Future | Jaws | E.T. the Extra-Terrestrial | Oppenheimer | Schindler's List | Despicable Me
paramount-pictures: Titanic | Forrest Gump | The Godfather | Top Gun | Mission: Impossible | Dune
sony: Spider-Man: Into the Spider-Verse | Men in Black | Ghostbusters | Zombieland | Bad Boys | Little Miss Sunshine
fox: Avatar | Die Hard | Alien | Home Alone | Deadpool | Titanic
searchlight: Slumdog Millionaire | Birdman or (The Unexpected Virtue of Ignorance) | The Shape of Water | Juno | Little Miss Sunshine
lionsgate: John Wick | The Hunger Games | Saw | La La Land | Dune
mgm: Rocky | Skyfall | The Silence of the Lambs | Gladiator | Pulp Fiction
illumination: Despicable Me | Minions | The Super Mario Bros. Movie | Sing | The Secret Life of Pets | The Lorax
amblin: E.T. the Extra-Terrestrial | Jurassic Park | Back to the Future | Gremlins | The Goonies
disney-animation-studios: Snow White and the Seven Dwarfs | The Lion King | Beauty and the Beast | Aladdin | Frozen | Moana | Tangled | Zootopia
new-line: The Lord of the Rings: The Fellowship of the Ring | Se7en | Elf | The Mask | Rush Hour | A Nightmare on Elm Street | The Notebook | Wedding Crashers
miramax: Pulp Fiction | Good Will Hunting | Shakespeare in Love | Chicago | Kill Bill: Vol. 1 | Scream | The English Patient | No Country for Old Men
castle-rock: The Shawshank Redemption | When Harry Met Sally... | Misery | Stand by Me | A Few Good Men | The Green Mile | City Slickers | Dolores Claiborne
blue-sky: Ice Age | Rio | Horton Hears a Who! | Robots | Ferdinand | The Peanuts Movie | Epic | Spies in Disguise
sony-animation: Spider-Man: Into the Spider-Verse | Spider-Man: Across the Spider-Verse | The Mitchells vs. the Machines | Hotel Transylvania | Cloudy with a Chance of Meatballs | Surf's Up | Arthur Christmas | KPop Demon Hunters
aardman: Chicken Run | Wallace & Gromit: The Curse of the Were-Rabbit | Shaun the Sheep Movie | Early Man | Flushed Away | The Pirates! In an Adventure with Scientists! | Arthur Christmas | Wallace & Gromit: Vengeance Most Fowl
toho: Seven Samurai | Godzilla | Godzilla Minus One | Throne of Blood | Ran | Yojimbo | High and Low | Rashomon
laika: Coraline | ParaNorman | Kubo and the Two Strings | Missing Link | The Boxtrolls
legendary: Godzilla | Pacific Rim | Dune | Kong: Skull Island | 300 | Inception
focus: Brokeback Mountain | Lost in Translation | Pride & Prejudice | Atonement | Eternal Sunshine of the Spotless Mind | Coraline
fx: Fargo#s | The Bear | American Horror Story | Atlanta | The Shield
amc: Breaking Bad | Mad Men | The Walking Dead | Better Call Saul
showtime: Dexter | Homeland | Billions | Shameless | Yellowjackets
starz: Outlander | Spartacus | Power | Black Sails
bbc: Doctor Who | Sherlock | Planet Earth | Peaky Blinders | Fleabag | Line of Duty
adult-swim: Rick and Morty | Aqua Teen Hunger Force | The Venture Bros. | Samurai Jack | Robot Chicken
nickelodeon: SpongeBob SquarePants | Avatar: The Last Airbender | Rugrats | Hey Arnold! | The Fairly OddParents
cartoon-network: Adventure Time | Steven Universe | Dexter's Laboratory | Courage the Cowardly Dog | Samurai Jack
dia-de-muertos: Coco | The Book of Life | Frida | Like Water for Chocolate | Spectre | Roma | Pan's Labyrinth | Amores Perros | Y Tu Mamá También
bastille-day: Amélie | Midnight in Paris | The Intouchables | Les Misérables | Amour | La Haine | Ratatouille | Lupin | Call My Agent!
canada-day: Scott Pilgrim vs. the World | Room | Incendies | Goon | The Sweet Hereafter | Schitt's Creek | Letterkenny | Trailer Park Boys | Anne with an E | Kim's Convenience | Orphan Black
holi: Yeh Jawaani Hai Deewani | Sholay | Dilwale Dulhania Le Jayenge | Lagaan | Zindagi Na Milegi Dobara | Kal Ho Naa Ho | Barfi! | Queen | 3 Idiots | Dangal
eid-al-adha: The Message | Lion of the Desert | Yomeddine | Wadjda | Theeb | Ramy
golden-week: Spirited Away | My Neighbor Totoro | Seven Samurai | Your Name. | Tokyo Story | Departures | Shoplifters | Drive My Car | Godzilla Minus One | Perfect Days | Kiki's Delivery Service | Princess Mononoke | Midnight Diner | Shogun
`;

export type SnapshotRow = readonly [kind: 'm' | 's', title: string, year: number, cert: string, runtime: number, genres: string, lang: string, flags?: string];

/** title rows, keyed `Title` (films) / `Title#s` (a series sharing a film's name) — first definition wins */
function parseTitles(): Map<string, SnapshotRow> {
  const out = new Map<string, SnapshotRow>();
  for (const line of TITLES.split('\n')) {
    if (!line.trim()) continue;
    const [k, title, year, cert, runtime, genres, lang, flags = ''] = line.split(';');
    const row: SnapshotRow = [k as 'm' | 's', title, Number(year), cert, Number(runtime) || 0, genres.split('/').join('|'), lang, flags];
    const key = out.has(title) ? `${title}#${k}` : title;
    if (!out.has(key)) out.set(key, row);
  }
  return out;
}

const COLLECTION_TITLES = parseTitles();

/** collection id → its titles, in the order listed (unknown references are a test failure, see tests) */
export const COLLECTION_LISTS: Record<string, SnapshotRow[]> = (() => {
  const out: Record<string, SnapshotRow[]> = {};
  for (const line of LISTS.split('\n')) {
    const m = line.match(/^([a-z0-9-]+):\s*(.+)$/);
    if (!m) continue;
    out[m[1]] = m[2].split(' | ').map((t) => COLLECTION_TITLES.get(t.trim())).filter((r): r is SnapshotRow => !!r);
  }
  return out;
})();

/** references in LISTS that don't name a title in TITLES (tests: must be empty) */
export function unknownReferences(): string[] {
  const bad: string[] = [];
  for (const line of LISTS.split('\n')) {
    const m = line.match(/^([a-z0-9-]+):\s*(.+)$/);
    if (!m) continue;
    for (const t of m[2].split(' | ')) if (!COLLECTION_TITLES.has(t.trim())) bad.push(`${m[1]}: ${t.trim()}`);
  }
  return bad;
}
