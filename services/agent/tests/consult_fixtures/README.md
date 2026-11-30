# Consultation evaluation set

One JSON file per face. Each holds several captures of that face from the Consult tab's
**Copy measurements** button: different distances, lighting, days. `test_face_profile.py`
checks that every capture of a face gets the same profile, and the shape you expect if
you set `expect_top_shape`.

```json
{
  "face": "anonymous label, never a name",
  "expect_top_shape": "oval",
  "captures": [ { "length_to_cheek_width": 1.31, "...": "..." } ]
}
```

Only measurements go here, never photos or names. Ask before capturing someone's face.

Ideas to try when this set shows wobble:
- Correct widths for small head turns using the points' depth, instead of only rejecting
  turned frames.
- Use the hairline (when visible) instead of the top of the mesh for face length.
- Average several 1-second windows per capture.
- Tune `THRESHOLDS` in `face_profile.py` against the expected shapes.
