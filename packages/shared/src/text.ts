import { z } from "zod";

/** Text the database can hold: anything but a NUL character. Every field of free text and every client_uid is checked with it. */
export const keptText = () => z.string().refine((text) => !text.includes("\u0000"), "has a character in it that cannot be kept");
