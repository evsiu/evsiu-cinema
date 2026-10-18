#!/usr/bin/env node
// Profile avatars: a curated set of Microsoft Fluent Emoji 3D (MIT, https://github.com/microsoft/fluentui-emoji),
// pinned to one commit. Downloads each 256 px 3D PNG (and its metadata.json for search keywords), re-encodes it with
// sharp to WebP (256 px, q 85, alpha kept) under web/public/avatars/fluent/<id>.webp, and writes the manifest
// shared/avatar-catalog.json [{ id, label, category, keywords, file, bg }]. The outputs are committed (the app works
// offline); run this only to change the set.
//   node scripts/fetch-avatars.mjs [--from <dir of already-downloaded PNGs>] [--cache <dir>]
// bg: two colours from the app's Taliesin palette (light centre → darker edge of a radial gradient), chosen to
// contrast with the emoji's own average colour; the web tile and the PNG the BFF uploads to Jellyfin both draw it
// with shared/avatars.ts.
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

export const COMMIT = '1ffb34c752ecf5d402f04cfb4b392c77f57c54bc';
const RAW = `https://raw.githubusercontent.com/microsoft/fluentui-emoji/${COMMIT}/assets/`;
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(root, 'web/public/avatars/fluent');
const MANIFEST = join(root, 'shared/avatar-catalog.json');

const arg = (k) => {
  const i = process.argv.indexOf(k);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const FROM = arg('--from');
const CACHE = arg('--cache') ?? join(root, 'node_modules/.cache/fluent-emoji', COMMIT);

/** [label, category, path under assets/] — the order is the picker's order */
const SET = [
  ["Fox", "Animals", "Fox/3D/fox_3d.png"],
  ["Cat face", "Animals", "Cat face/3D/cat_face_3d.png"],
  ["Dog face", "Animals", "Dog face/3D/dog_face_3d.png"],
  ["Panda", "Animals", "Panda/3D/panda_3d.png"],
  ["Tiger face", "Animals", "Tiger face/3D/tiger_face_3d.png"],
  ["Lion", "Animals", "Lion/3D/lion_3d.png"],
  ["Koala", "Animals", "Koala/3D/koala_3d.png"],
  ["Rabbit face", "Animals", "Rabbit face/3D/rabbit_face_3d.png"],
  ["Bear", "Animals", "Bear/3D/bear_3d.png"],
  ["Polar bear", "Animals", "Polar bear/3D/polar_bear_3d.png"],
  ["Monkey face", "Animals", "Monkey face/3D/monkey_face_3d.png"],
  ["Wolf", "Animals", "Wolf/3D/wolf_3d.png"],
  ["Frog", "Animals", "Frog/3D/frog_3d.png"],
  ["Penguin", "Animals", "Penguin/3D/penguin_3d.png"],
  ["Owl", "Animals", "Owl/3D/owl_3d.png"],
  ["Pig face", "Animals", "Pig face/3D/pig_face_3d.png"],
  ["Hedgehog", "Animals", "Hedgehog/3D/hedgehog_3d.png"],
  ["Raccoon", "Animals", "Raccoon/3D/raccoon_3d.png"],
  ["Sloth", "Animals", "Sloth/3D/sloth_3d.png"],
  ["Otter", "Animals", "Otter/3D/otter_3d.png"],
  ["Elephant", "Animals", "Elephant/3D/elephant_3d.png"],
  ["Giraffe", "Animals", "Giraffe/3D/giraffe_3d.png"],
  ["Zebra", "Animals", "Zebra/3D/zebra_3d.png"],
  ["Horse face", "Animals", "Horse face/3D/horse_face_3d.png"],
  ["Dolphin", "Animals", "Dolphin/3D/dolphin_3d.png"],
  ["Whale", "Animals", "Whale/3D/whale_3d.png"],
  ["Octopus", "Animals", "Octopus/3D/octopus_3d.png"],
  ["Shark", "Animals", "Shark/3D/shark_3d.png"],
  ["Tropical fish", "Animals", "Tropical fish/3D/tropical_fish_3d.png"],
  ["Turtle", "Animals", "Turtle/3D/turtle_3d.png"],
  ["Parrot", "Animals", "Parrot/3D/parrot_3d.png"],
  ["Flamingo", "Animals", "Flamingo/3D/flamingo_3d.png"],
  ["Peacock", "Animals", "Peacock/3D/peacock_3d.png"],
  ["Butterfly", "Animals", "Butterfly/3D/butterfly_3d.png"],
  ["Lady beetle", "Animals", "Lady beetle/3D/lady_beetle_3d.png"],
  ["Honeybee", "Animals", "Honeybee/3D/honeybee_3d.png"],
  ["Bison", "Animals", "Bison/3D/bison_3d.png"],
  ["Swan", "Animals", "Swan/3D/swan_3d.png"],
  ["Eagle", "Animals", "Eagle/3D/eagle_3d.png"],
  ["Baby chick", "Animals", "Baby chick/3D/baby_chick_3d.png"],
  ["Grinning face", "Faces", "Grinning face/3D/grinning_face_3d.png"],
  ["Smiling face with sunglasses", "Faces", "Smiling face with sunglasses/3D/smiling_face_with_sunglasses_3d.png"],
  ["Star-struck", "Faces", "Star-struck/3D/star-struck_3d.png"],
  ["Nerd face", "Faces", "Nerd face/3D/nerd_face_3d.png"],
  ["Cowboy hat face", "Faces", "Cowboy hat face/3D/cowboy_hat_face_3d.png"],
  ["Partying face", "Faces", "Partying face/3D/partying_face_3d.png"],
  ["Smiling face with hearts", "Faces", "Smiling face with hearts/3D/smiling_face_with_hearts_3d.png"],
  ["Winking face", "Faces", "Winking face/3D/winking_face_3d.png"],
  ["Face with tongue", "Faces", "Face with tongue/3D/face_with_tongue_3d.png"],
  ["Zany face", "Faces", "Zany face/3D/zany_face_3d.png"],
  ["Thinking face", "Faces", "Thinking face/3D/thinking_face_3d.png"],
  ["Shushing face", "Faces", "Shushing face/3D/shushing_face_3d.png"],
  ["Face with monocle", "Faces", "Face with monocle/3D/face_with_monocle_3d.png"],
  ["Smirking face", "Faces", "Smirking face/3D/smirking_face_3d.png"],
  ["Sleeping face", "Faces", "Sleeping face/3D/sleeping_face_3d.png"],
  ["Hugging face", "Faces", "Hugging face/3D/hugging_face_3d.png"],
  ["Smiling face with halo", "Faces", "Smiling face with halo/3D/smiling_face_with_halo_3d.png"],
  ["Smiling face with horns", "Faces", "Smiling face with horns/3D/smiling_face_with_horns_3d.png"],
  ["Upside-down face", "Faces", "Upside-down face/3D/upside-down_face_3d.png"],
  ["Melting face", "Faces", "Melting face/3D/melting_face_3d.png"],
  ["Saluting face", "Faces", "Saluting face/3D/saluting_face_3d.png"],
  ["Rolling on the floor laughing", "Faces", "Rolling on the floor laughing/3D/rolling_on_the_floor_laughing_3d.png"],
  ["Exploding head", "Faces", "Exploding head/3D/exploding_head_3d.png"],
  ["Woozy face", "Faces", "Woozy face/3D/woozy_face_3d.png"],
  ["Money-mouth face", "Faces", "Money-mouth face/3D/money-mouth_face_3d.png"],
  ["Face blowing a kiss", "Faces", "Face blowing a kiss/3D/face_blowing_a_kiss_3d.png"],
  ["Pleading face", "Faces", "Pleading face/3D/pleading_face_3d.png"],
  ["Robot", "Characters", "Robot/3D/robot_3d.png"],
  ["Alien", "Characters", "Alien/3D/alien_3d.png"],
  ["Alien monster", "Characters", "Alien monster/3D/alien_monster_3d.png"],
  ["Ghost", "Characters", "Ghost/3D/ghost_3d.png"],
  ["Skull", "Characters", "Skull/3D/skull_3d.png"],
  ["Clown face", "Characters", "Clown face/3D/clown_face_3d.png"],
  ["Jack-o-lantern", "Characters", "Jack-o-lantern/3D/jack-o-lantern_3d.png"],
  ["Pile of poo", "Characters", "Pile of poo/3D/pile_of_poo_3d.png"],
  ["Astronaut", "Characters", "Astronaut/Default/3D/astronaut_3d_default.png"],
  ["Ninja", "Characters", "Ninja/Default/3D/ninja_3d_default.png"],
  ["Detective", "Characters", "Detective/Default/3D/detective_3d_default.png"],
  ["Technologist", "Characters", "Technologist/Default/3D/technologist_3d_default.png"],
  ["Artist", "Characters", "Artist/Default/3D/artist_3d_default.png"],
  ["Cook", "Characters", "Cook/Default/3D/cook_3d_default.png"],
  ["Singer", "Characters", "Singer/Default/3D/singer_3d_default.png"],
  ["Scientist", "Characters", "Scientist/Default/3D/scientist_3d_default.png"],
  ["Pilot", "Characters", "Pilot/Default/3D/pilot_3d_default.png"],
  ["Firefighter", "Characters", "Firefighter/Default/3D/firefighter_3d_default.png"],
  ["Person in tuxedo", "Characters", "Person in tuxedo/Default/3D/person_in_tuxedo_3d_default.png"],
  ["Prince", "Characters", "Prince/Default/3D/prince_3d_default.png"],
  ["Princess", "Characters", "Princess/Default/3D/princess_3d_default.png"],
  ["Man superhero", "Characters", "Man superhero/Default/3D/man_superhero_3d_default.png"],
  ["Woman superhero", "Characters", "Woman superhero/Default/3D/woman_superhero_3d_default.png"],
  ["Woman supervillain", "Characters", "Woman supervillain/Default/3D/woman_supervillain_3d_default.png"],
  ["Man zombie", "Characters", "Man zombie/3D/man_zombie_3d.png"],
  ["Woman zombie", "Characters", "Woman zombie/3D/woman_zombie_3d.png"],
  ["Santa claus", "Characters", "Santa claus/Default/3D/santa_claus_3d_default.png"],
  ["Dragon", "Fantasy", "Dragon/3D/dragon_3d.png"],
  ["Dragon face", "Fantasy", "Dragon face/3D/dragon_face_3d.png"],
  ["Unicorn", "Fantasy", "Unicorn/3D/unicorn_3d.png"],
  ["Phoenix bird", "Fantasy", "Phoenix bird/3D/phoenix_bird_3d.png"],
  ["Crystal ball", "Fantasy", "Crystal ball/3D/crystal_ball_3d.png"],
  ["Magic wand", "Fantasy", "Magic wand/3D/magic_wand_3d.png"],
  ["Sparkles", "Fantasy", "Sparkles/3D/sparkles_3d.png"],
  ["Castle", "Fantasy", "Castle/3D/castle_3d.png"],
  ["Crown", "Fantasy", "Crown/3D/crown_3d.png"],
  ["Gem stone", "Fantasy", "Gem stone/3D/gem_stone_3d.png"],
  ["Shield", "Fantasy", "Shield/3D/shield_3d.png"],
  ["Crossed swords", "Fantasy", "Crossed swords/3D/crossed_swords_3d.png"],
  ["Joker", "Fantasy", "Joker/3D/joker_3d.png"],
  ["Woman mage", "Fantasy", "Woman mage/Default/3D/woman_mage_3d_default.png"],
  ["Man mage", "Fantasy", "Man mage/Default/3D/man_mage_3d_default.png"],
  ["Woman fairy", "Fantasy", "Woman fairy/Default/3D/woman_fairy_3d_default.png"],
  ["Woman genie", "Fantasy", "Woman genie/3D/woman_genie_3d.png"],
  ["Man genie", "Fantasy", "Man genie/3D/man_genie_3d.png"],
  ["Woman elf", "Fantasy", "Woman elf/Default/3D/woman_elf_3d_default.png"],
  ["Man elf", "Fantasy", "Man elf/Default/3D/man_elf_3d_default.png"],
  ["Man vampire", "Fantasy", "Man vampire/Default/3D/man_vampire_3d_default.png"],
  ["Woman vampire", "Fantasy", "Woman vampire/Default/3D/woman_vampire_3d_default.png"],
  ["Ogre", "Fantasy", "Ogre/3D/ogre_3d.png"],
  ["Goblin", "Fantasy", "Goblin/3D/goblin_3d.png"],
  ["Troll", "Fantasy", "Troll/3D/troll_3d.png"],
  ["Pizza", "Food", "Pizza/3D/pizza_3d.png"],
  ["Hamburger", "Food", "Hamburger/3D/hamburger_3d.png"],
  ["Taco", "Food", "Taco/3D/taco_3d.png"],
  ["Burrito", "Food", "Burrito/3D/burrito_3d.png"],
  ["Sushi", "Food", "Sushi/3D/sushi_3d.png"],
  ["Doughnut", "Food", "Doughnut/3D/doughnut_3d.png"],
  ["Cookie", "Food", "Cookie/3D/cookie_3d.png"],
  ["Birthday cake", "Food", "Birthday cake/3D/birthday_cake_3d.png"],
  ["Cupcake", "Food", "Cupcake/3D/cupcake_3d.png"],
  ["Ice cream", "Food", "Ice cream/3D/ice_cream_3d.png"],
  ["Lollipop", "Food", "Lollipop/3D/lollipop_3d.png"],
  ["Hot dog", "Food", "Hot dog/3D/hot_dog_3d.png"],
  ["French fries", "Food", "French fries/3D/french_fries_3d.png"],
  ["Avocado", "Food", "Avocado/3D/avocado_3d.png"],
  ["Watermelon", "Food", "Watermelon/3D/watermelon_3d.png"],
  ["Strawberry", "Food", "Strawberry/3D/strawberry_3d.png"],
  ["Peach", "Food", "Peach/3D/peach_3d.png"],
  ["Pineapple", "Food", "Pineapple/3D/pineapple_3d.png"],
  ["Banana", "Food", "Banana/3D/banana_3d.png"],
  ["Red apple", "Food", "Red apple/3D/red_apple_3d.png"],
  ["Croissant", "Food", "Croissant/3D/croissant_3d.png"],
  ["Pancakes", "Food", "Pancakes/3D/pancakes_3d.png"],
  ["Waffle", "Food", "Waffle/3D/waffle_3d.png"],
  ["Bento box", "Food", "Bento box/3D/bento_box_3d.png"],
  ["Steaming bowl", "Food", "Steaming bowl/3D/steaming_bowl_3d.png"],
  ["Dumpling", "Food", "Dumpling/3D/dumpling_3d.png"],
  ["Bubble tea", "Food", "Bubble tea/3D/bubble_tea_3d.png"],
  ["Hot beverage", "Food", "Hot beverage/3D/hot_beverage_3d.png"],
  ["Tropical drink", "Food", "Tropical drink/3D/tropical_drink_3d.png"],
  ["Spaghetti", "Food", "Spaghetti/3D/spaghetti_3d.png"],
  ["Rainbow", "Nature", "Rainbow/3D/rainbow_3d.png"],
  ["Cloud", "Nature", "Cloud/3D/cloud_3d.png"],
  ["Snowflake", "Nature", "Snowflake/3D/snowflake_3d.png"],
  ["Snowman", "Nature", "Snowman/3D/snowman_3d.png"],
  ["High voltage", "Nature", "High voltage/3D/high_voltage_3d.png"],
  ["Fire", "Nature", "Fire/3D/fire_3d.png"],
  ["Water wave", "Nature", "Water wave/3D/water_wave_3d.png"],
  ["Volcano", "Nature", "Volcano/3D/volcano_3d.png"],
  ["Snow-capped mountain", "Nature", "Snow-capped mountain/3D/snow-capped_mountain_3d.png"],
  ["Desert island", "Nature", "Desert island/3D/desert_island_3d.png"],
  ["Cactus", "Nature", "Cactus/3D/cactus_3d.png"],
  ["Palm tree", "Nature", "Palm tree/3D/palm_tree_3d.png"],
  ["Evergreen tree", "Nature", "Evergreen tree/3D/evergreen_tree_3d.png"],
  ["Deciduous tree", "Nature", "Deciduous tree/3D/deciduous_tree_3d.png"],
  ["Four leaf clover", "Nature", "Four leaf clover/3D/four_leaf_clover_3d.png"],
  ["Maple leaf", "Nature", "Maple leaf/3D/maple_leaf_3d.png"],
  ["Sunflower", "Nature", "Sunflower/3D/sunflower_3d.png"],
  ["Hibiscus", "Nature", "Hibiscus/3D/hibiscus_3d.png"],
  ["Cherry blossom", "Nature", "Cherry blossom/3D/cherry_blossom_3d.png"],
  ["Rose", "Nature", "Rose/3D/rose_3d.png"],
  ["Tulip", "Nature", "Tulip/3D/tulip_3d.png"],
  ["Lotus", "Nature", "Lotus/3D/lotus_3d.png"],
  ["Mushroom", "Nature", "Mushroom/3D/mushroom_3d.png"],
  ["Potted plant", "Nature", "Potted plant/3D/potted_plant_3d.png"],
  ["Spiral shell", "Nature", "Spiral shell/3D/spiral_shell_3d.png"],
  ["Rocket", "Space", "Rocket/3D/rocket_3d.png"],
  ["Flying saucer", "Space", "Flying saucer/3D/flying_saucer_3d.png"],
  ["Ringed planet", "Space", "Ringed planet/3D/ringed_planet_3d.png"],
  ["Milky way", "Space", "Milky way/3D/milky_way_3d.png"],
  ["Comet", "Space", "Comet/3D/comet_3d.png"],
  ["Shooting star", "Space", "Shooting star/3D/shooting_star_3d.png"],
  ["Glowing star", "Space", "Glowing star/3D/glowing_star_3d.png"],
  ["Star", "Space", "Star/3D/star_3d.png"],
  ["Dizzy", "Space", "Dizzy/3D/dizzy_3d.png"],
  ["Satellite", "Space", "Satellite/3D/satellite_3d.png"],
  ["Telescope", "Space", "Telescope/3D/telescope_3d.png"],
  ["Sun", "Space", "Sun/3D/sun_3d.png"],
  ["Sun with face", "Space", "Sun with face/3D/sun_with_face_3d.png"],
  ["Crescent moon", "Space", "Crescent moon/3D/crescent_moon_3d.png"],
  ["Full moon", "Space", "Full moon/3D/full_moon_3d.png"],
  ["Full moon face", "Space", "Full moon face/3D/full_moon_face_3d.png"],
  ["New moon face", "Space", "New moon face/3D/new_moon_face_3d.png"],
  ["First quarter moon face", "Space", "First quarter moon face/3D/first_quarter_moon_face_3d.png"],
  ["Night with stars", "Space", "Night with stars/3D/night_with_stars_3d.png"],
  ["Globe showing americas", "Space", "Globe showing americas/3D/globe_showing_americas_3d.png"],
  ["Globe showing europe-africa", "Space", "Globe showing europe-africa/3D/globe_showing_europe-africa_3d.png"],
  ["Globe showing asia-australia", "Space", "Globe showing asia-australia/3D/globe_showing_asia-australia_3d.png"],
  ["Soccer ball", "Sports & Games", "Soccer ball/3D/soccer_ball_3d.png"],
  ["Basketball", "Sports & Games", "Basketball/3D/basketball_3d.png"],
  ["American football", "Sports & Games", "American football/3D/american_football_3d.png"],
  ["Baseball", "Sports & Games", "Baseball/3D/baseball_3d.png"],
  ["Tennis", "Sports & Games", "Tennis/3D/tennis_3d.png"],
  ["Volleyball", "Sports & Games", "Volleyball/3D/volleyball_3d.png"],
  ["Ping pong", "Sports & Games", "Ping pong/3D/ping_pong_3d.png"],
  ["Badminton", "Sports & Games", "Badminton/3D/badminton_3d.png"],
  ["Ice hockey", "Sports & Games", "Ice hockey/3D/ice_hockey_3d.png"],
  ["Bowling", "Sports & Games", "Bowling/3D/bowling_3d.png"],
  ["Skateboard", "Sports & Games", "Skateboard/3D/skateboard_3d.png"],
  ["Roller skate", "Sports & Games", "Roller skate/3D/roller_skate_3d.png"],
  ["Skis", "Sports & Games", "Skis/3D/skis_3d.png"],
  ["Snowboarder", "Sports & Games", "Snowboarder/Default/3D/snowboarder_3d_default.png"],
  ["Person surfing", "Sports & Games", "Person surfing/Default/3D/person_surfing_3d_default.png"],
  ["Trophy", "Sports & Games", "Trophy/3D/trophy_3d.png"],
  ["1st place medal", "Sports & Games", "1st place medal/3D/1st_place_medal_3d.png"],
  ["Boxing glove", "Sports & Games", "Boxing glove/3D/boxing_glove_3d.png"],
  ["Martial arts uniform", "Sports & Games", "Martial arts uniform/3D/martial_arts_uniform_3d.png"],
  ["Racing car", "Sports & Games", "Racing car/3D/racing_car_3d.png"],
  ["Chequered flag", "Sports & Games", "Chequered flag/3D/chequered_flag_3d.png"],
  ["Bow and arrow", "Sports & Games", "Bow and arrow/3D/bow_and_arrow_3d.png"],
  ["Bullseye", "Sports & Games", "Bullseye/3D/bullseye_3d.png"],
  ["Pool 8 ball", "Sports & Games", "Pool 8 ball/3D/pool_8_ball_3d.png"],
  ["Video game", "Sports & Games", "Video game/3D/video_game_3d.png"],
  ["Joystick", "Sports & Games", "Joystick/3D/joystick_3d.png"],
  ["Game die", "Sports & Games", "Game die/3D/game_die_3d.png"],
  ["Chess pawn", "Sports & Games", "Chess pawn/3D/chess_pawn_3d.png"],
  ["Puzzle piece", "Sports & Games", "Puzzle piece/3D/puzzle_piece_3d.png"],
  ["Kite", "Sports & Games", "Kite/3D/kite_3d.png"],
  ["Popcorn", "Objects & Entertainment", "Popcorn/3D/popcorn_3d.png"],
  ["Movie camera", "Objects & Entertainment", "Movie camera/3D/movie_camera_3d.png"],
  ["Clapper board", "Objects & Entertainment", "Clapper board/3D/clapper_board_3d.png"],
  ["Film projector", "Objects & Entertainment", "Film projector/3D/film_projector_3d.png"],
  ["Television", "Objects & Entertainment", "Television/3D/television_3d.png"],
  ["Performing arts", "Objects & Entertainment", "Performing arts/3D/performing_arts_3d.png"],
  ["Headphone", "Objects & Entertainment", "Headphone/3D/headphone_3d.png"],
  ["Guitar", "Objects & Entertainment", "Guitar/3D/guitar_3d.png"],
  ["Saxophone", "Objects & Entertainment", "Saxophone/3D/saxophone_3d.png"],
  ["Trumpet", "Objects & Entertainment", "Trumpet/3D/trumpet_3d.png"],
  ["Violin", "Objects & Entertainment", "Violin/3D/violin_3d.png"],
  ["Drum", "Objects & Entertainment", "Drum/3D/drum_3d.png"],
  ["Microphone", "Objects & Entertainment", "Microphone/3D/microphone_3d.png"],
  ["Musical keyboard", "Objects & Entertainment", "Musical keyboard/3D/musical_keyboard_3d.png"],
  ["Camera", "Objects & Entertainment", "Camera/3D/camera_3d.png"],
  ["Teddy bear", "Objects & Entertainment", "Teddy bear/3D/teddy_bear_3d.png"],
  ["Balloon", "Objects & Entertainment", "Balloon/3D/balloon_3d.png"],
  ["Party popper", "Objects & Entertainment", "Party popper/3D/party_popper_3d.png"],
  ["Wrapped gift", "Objects & Entertainment", "Wrapped gift/3D/wrapped_gift_3d.png"],
  ["Light bulb", "Objects & Entertainment", "Light bulb/3D/light_bulb_3d.png"],
  ["Laptop", "Objects & Entertainment", "Laptop/3D/laptop_3d.png"],
  ["Top hat", "Objects & Entertainment", "Top hat/3D/top_hat_3d.png"],
  ["Sunglasses", "Objects & Entertainment", "Sunglasses/3D/sunglasses_3d.png"],
  ["Artist palette", "Objects & Entertainment", "Artist palette/3D/artist_palette_3d.png"],
  ["Paintbrush", "Objects & Entertainment", "Paintbrush/3D/paintbrush_3d.png"],
  ["Books", "Objects & Entertainment", "Books/3D/books_3d.png"],
  ["Ferris wheel", "Objects & Entertainment", "Ferris wheel/3D/ferris_wheel_3d.png"],
  ["Roller coaster", "Objects & Entertainment", "Roller coaster/3D/roller_coaster_3d.png"],
  ["Circus tent", "Objects & Entertainment", "Circus tent/3D/circus_tent_3d.png"],
  ["Sailboat", "Objects & Entertainment", "Sailboat/3D/sailboat_3d.png"],
  ["Candle", "Objects & Entertainment", "Candle/3D/candle_3d.png"],];

/** nicer labels than the CLDR names for a few */
const LABELS = {
  'Santa claus': 'Santa Claus',
  'Globe showing americas': 'Globe (Americas)',
  'Globe showing europe-africa': 'Globe (Europe & Africa)',
  'Globe showing asia-australia': 'Globe (Asia & Australia)',
  'Smiling face with sunglasses': 'Cool face',
  'Smiling face with hearts': 'Hearts face',
  'Smiling face with halo': 'Halo face',
  'Smiling face with horns': 'Horns face',
  'Rolling on the floor laughing': 'Laughing face',
  'Pool 8 ball': 'Eight ball',
  Headphone: 'Headphones',
};
/** extra search words per category */
const EXTRA = {
  Animals: ['animal', 'pet', 'zoo'],
  Faces: ['face', 'emoji', 'smiley', 'mood'],
  Characters: ['person', 'character', 'people'],
  Fantasy: ['magic', 'myth', 'legend'],
  Food: ['food', 'snack', 'treat'],
  Nature: ['nature', 'outdoors'],
  Space: ['space', 'sky', 'night'],
  'Sports & Games': ['sport', 'game', 'play'],
  'Objects & Entertainment': ['object', 'fun', 'entertainment'],
};

/** Taliesin / Wright palette (web/src/styles/tokens.css + the art-glass colours): [centre, edge] */
const BACKGROUNDS = {
  cherokee: ['#c8604a', '#7a2c1e'],
  seal: ['#e3a08f', '#a95c4c'],
  ochre: ['#e8bf7c', '#a8752c'],
  oak: ['#c09468', '#6c4a2d'],
  sand: ['#f1e6cf', '#c9b38b'],
  sage: ['#b4bc94', '#66724a'],
  prairie: ['#86a872', '#3c5a36'],
  teal: ['#6fb7c2', '#24606b'],
  midnight: ['#46658c', '#16233a'],
  plum: ['#93739f', '#45304f'],
};

const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
function fnv(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}
const rgb = (c) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16) / 255);
function hsl([r, g, b]) {
  const mx = Math.max(r, g, b);
  const mn = Math.min(r, g, b);
  const l = (mx + mn) / 2;
  const d = mx - mn;
  if (!d) return [0, 0, l];
  const s = d / (1 - Math.abs(2 * l - 1));
  let h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  h = (h * 60 + 360) % 360;
  return [h, s, l];
}

/** the background that best sets off the emoji: far in hue (weighted by how colourful both are) and in lightness */
async function pickBg(id, png) {
  const { data, info } = await sharp(png).resize(32, 32).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  let r = 0;
  let g = 0;
  let b = 0;
  let n = 0;
  for (let i = 0; i < info.width * info.height; i++) {
    if (data[i * 4 + 3] < 128) continue;
    r += data[i * 4];
    g += data[i * 4 + 1];
    b += data[i * 4 + 2];
    n++;
  }
  const [eh, es, el] = hsl([r / n / 255, g / n / 255, b / n / 255]);
  const scored = Object.entries(BACKGROUNDS).map(([name, [c0, c1]]) => {
    const [bh, bs, l0] = hsl(rgb(c0));
    const bl = (l0 + hsl(rgb(c1))[2]) / 2;
    const dh = Math.min(Math.abs(eh - bh), 360 - Math.abs(eh - bh)) / 180;
    return { name, score: dh * Math.min(es, bs) * 1.6 + Math.abs(el - bl) * 1.4 };
  });
  scored.sort((x, y) => y.score - x.score);
  // a little variety: one of the three best, stable per id
  return scored[fnv(id) % 3].name;
}

async function getBuf(rel) {
  const local = FROM && join(FROM, basename(rel));
  if (local && !rel.endsWith('metadata.json') && existsSync(local)) return readFileSync(local);
  const cached = join(CACHE, rel);
  if (existsSync(cached)) return readFileSync(cached);
  const res = await fetch(RAW + rel.split('/').map(encodeURIComponent).join('/'));
  if (!res.ok) throw new Error(`${res.status} ${rel}`);
  const buf = Buffer.from(await res.arrayBuffer());
  mkdirSync(dirname(cached), { recursive: true });
  writeFileSync(cached, buf);
  return buf;
}

const STOP = new Set(['a', 'an', 'the', 'with', 'of', 'and', 'on', 'in', 'to', 'for']);
async function keywordsFor(path, name, label, category) {
  const folder = path.split('/')[0];
  const words = new Set([...`${name} ${label}`.toLowerCase().split(/[^a-z0-9]+/), ...EXTRA[category]]);
  try {
    const meta = JSON.parse((await getBuf(`${folder}/metadata.json`)).toString('utf8'));
    for (const k of [...(meta.keywords ?? []), meta.cldr ?? '']) for (const w of String(k).toLowerCase().split(/[^a-z0-9]+/)) words.add(w);
  } catch (e) {
    console.warn(`no metadata for ${folder}: ${e.message}`);
  }
  for (const w of [...words]) if (!w || STOP.has(w)) words.delete(w);
  return [...words].sort();
}

async function main() {
  const ids = new Set();
  const out = [];
  mkdirSync(OUT, { recursive: true });
  for (const f of readdirSync(OUT)) if (f.endsWith('.webp')) rmSync(join(OUT, f));
  for (const [name, category, path] of SET) {
    const id = slug(name);
    if (ids.has(id)) throw new Error(`duplicate id ${id}`);
    ids.add(id);
    const png = await getBuf(path);
    const meta = await sharp(png).metadata();
    if (!meta.hasAlpha || !meta.width || meta.width < 200 || meta.width > 300) throw new Error(`${path}: expected a ~256 px PNG with alpha`);
    const file = `${id}.webp`;
    // (a few are not square, e.g. Ringed planet is 256 × 264: centred on a transparent 256 × 256)
    await sharp(png).resize(256, 256, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).webp({ quality: 85, alphaQuality: 90, effort: 6 }).toFile(join(OUT, file));
    const label = LABELS[name] ?? name;
    out.push({ id, label, category, keywords: await keywordsFor(path, name, label, category), file, bg: BACKGROUNDS[await pickBg(id, png)] });
  }
  // one entry per line: small diffs when the set changes
  writeFileSync(MANIFEST, `[\n${out.map((e) => `  ${JSON.stringify(e)}`).join(',\n')}\n]\n`);
  const cats = {};
  for (const e of out) cats[e.category] = (cats[e.category] ?? 0) + 1;
  const bytes = readdirSync(OUT).reduce((s, f) => s + readFileSync(join(OUT, f)).length, 0);
  console.log(`${out.length} avatars, ${(bytes / 1024).toFixed(0)} KB of WebP`, cats);
}

await main();
