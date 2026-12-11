// Kept apart from related.ts: the web app's map labels need only this, not the whole ranking module (first-load budget).
/**
 * TMDB's mood / tone tags (single adjectives: "awestruck", "suspenseful", "lighthearted", "admiring") as opposed to subjects
 * ("time travel", "superhero team"). A reason line reads "Space" or "Superhero team", never "Awestruck".
 */
export function isMoodTag(name: string): boolean {
  const w = name.trim().toLowerCase();
  if (!w || w.includes(' ')) return false;
  if (MOOD_WORDS.has(w)) return true;
  return /(ful|ous|struck)$/.test(w);
}
const MOOD_WORDS = new Set(['admiring', 'amazed', 'appreciative', 'approving', 'assertive', 'audacious', 'bewildered', 'cautionary', 'celebratory', 'compassionate', 'defiant', 'empathetic', 'enchanted', 'excited', 'exhilarated', 'frustrated', 'humorous', 'informative', 'inspirational', 'inspiring', 'reflective', 'suspenseful', 'thoughtful', 'uplifting', 'vibrant', 'zealous', 'ambivalent', 'aggressive', 'arrogant', 'baffled', 'callous', 'comforting', 'confident', 'depressing', 'didactic', 'disheartening', 'dreary', 'enraged', 'harsh', 'horrified', 'hopeless', 'mischievous', 'pessimistic', 'powerful', 'sarcastic', 'tender', 'triumphant', 'amused', 'angry', 'anxious', 'awestruck', 'bold', 'calm', 'complex', 'cozy', 'cruel', 'dark', 'dramatic', 'earnest', 'familiar', 'hopeful', 'intense', 'joyful', 'lighthearted', 'melancholy', 'nostalgic', 'playful', 'romantic', 'sad', 'sincere', 'tense', 'whimsical', 'witty', 'zany', 'absurd', 'admiring', 'adoring', 'sentimental', 'tragic', 'sympathetic', 'provocative', 'mysterious', 'gloomy', 'bittersweet', 'quirky', 'cheerful', 'hilarious']);
