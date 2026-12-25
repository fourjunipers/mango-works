/**
 * The provider answered, and its answer can't be read: asking again doesn't
 * help by itself, a person must look in its Dashboard. A word of our own until
 * @mango/payments has it among its REFUSALS; nothing else names it as a code.
 */
export const isNotUnderstood = (code: string): boolean => code === "not_understood";
