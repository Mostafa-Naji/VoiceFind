import assert from "node:assert/strict";
import test from "node:test";
import { searchNotes } from "../app/lib/search-notes.ts";

test("search preserves chat order, normalized Arabic and short spelling differences", () => {
  const notes = [{transcript:"عندي موعد في المدرسة"}, {transcript:"أهلاً بك في المكتبة"}, {transcript:"رح نلتقي بالمدرسة"}];
  assert.equal(searchNotes(notes,""),notes);
  assert.deepEqual(searchNotes(notes,"مدرسه"),[notes[0],notes[2]]);
  assert.deepEqual(searchNotes(notes,"المكتبه اهلا"),[notes[1]]);
  assert.deepEqual(searchNotes(notes,"موعذ"),[notes[0]]);
  assert.deepEqual(searchNotes(notes,"أستراليا"),[]);
  notes[1].transcript="تم إلغاء الموعد";
  assert.deepEqual(searchNotes(notes,"موعد"),[notes[0],notes[1]]);
});
