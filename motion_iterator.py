"""H3 Motion Iterator: pick a shot's prompt and reference pictures.

A Clip node describes one clip: a prompt, a duration, and any number of
optional picture, audio and video-frame inputs. Any number of Clips can be
wired into an Iterator's ``clip_0``, ``clip_1`` ... inputs; the Iterator
takes a ``clip_index`` and hands back the prompt and media for that clip.

The Iterator's outputs go straight into MiniMax H3 Reference to Video:

    H3 Motion Clip (shot 0) --\
    H3 Motion Clip (shot 1) ---> H3 Motion Iterator -> prompt
    H3 Motion Clip (shot 2) --/                     -> image_0 ..
                                                    -> audio_0 .. audio_3
                                                    -> video_0 .. video_3


``clip_index`` selects ``clip_<clip_index>`` by name, so a graph can
use Load Latent's clip_index (0 for the first clip) or H3 Chain Prompt's
clip_index (1 for the first clip) by numbering the Clip inputs the
same way. ``shared_prompt`` is placed above every shot's prompt.
"""

from comfy_api.latest import io

MotionClip = io.Custom("H3_MOTION_CLIP")
MAX_INPUTS = 100
MAX_IMAGES = 100
MAX_AUDIO = 100
MAX_VIDEO = 100

# Appended below a shot's prompt when their switch is on. Each keeps the
# label so the model sees which failure mode the block is guarding.
GUARDRAILS = (
    ("guard_anatomy", "Anatomy",
     "Natural human proportions, consistent facial identity across all "
     "frames, five fingers per hand, natural hand gestures, realistic eye "
     "movement, and smooth body mechanics. Avoid extra limbs, merged "
     "fingers, distorted faces, uncanny expressions, or morphing features."),
    ("guard_text", "Text",
     "Any visible text must use exact spelling, clean sans-serif or engraved "
     "lettering, high contrast against a flat static surface, and remain "
     "completely still and legible from start to finish. Static camera "
     "framing or slow steady motion with sharp focus across the text. Clean, "
     "uncluttered background with no extra signs, menus, screens, or random "
     "lettering. Avoid warped text, gibberish, misspelled words, extra "
     "letters, morphing letters, blur, or watermarks."),
    ("guard_physics", "Physics",
     "Realistic weight, gravity, and momentum. Objects remain solid and "
     "consistent in shape and size throughout the shot. Natural cloth drape "
     "and fluid dynamics. Avoid floating objects, melting shapes, clipping "
     "through surfaces, or disappearing props."),
    ("guard_consistency", "Consistency",
     "Stable, consistent lighting and color grading from start to finish. "
     "Locked textures, steady shadows, and smooth frame-to-frame motion. "
     "Avoid flickering, sudden exposure changes, texture boiling, or "
     "mid-shot style shifts."),
    ("guard_camera", "Camera",
     "Smooth, intentional camera movement on a stabilized rig. Consistent "
     "lens perspective and spatial depth. Avoid sudden zooms, erratic camera "
     "shake, warped background geometry, or fisheye distortion."),
)


def _guardrail_prompt(prompt, *switches):
    blocks = ["%s: %s" % (label, text)
              for (_, label, text), on in zip(GUARDRAILS, switches) if on]
    prompt = (prompt or "").rstrip()
    if not blocks:
        return prompt
    if prompt:
        return prompt + "\n\n" + "\n\n".join(blocks)
    return "\n\n".join(blocks)


def _media_outputs(kind, prefix, noun, count):
    return [kind.Output(
        display_name="%s_%d" % (prefix, i),
        tooltip="Reference %s %d for this shot. Nothing when the shot has "
                "no %s there." % (noun, i + 1, noun))
        for i in range(count)]


def _media_span(entries, key):
    needed = 0
    for shot_entry in entries.values():
        items = shot_entry.get(key) or {}
        indices = [int(name.rsplit("_", 1)[1]) for name in items
                   if "_" in name and name.rsplit("_", 1)[1].isdigit()]
        if indices:
            needed = max(needed, max(indices) + 1)
    return needed


def _connected_output_slots(prompt, node_id):
    if not prompt:
        return None
    node_id = str(node_id)
    slots = set()
    for node in prompt.values():
        for value in (node.get("inputs") or {}).values():
            if isinstance(value, list) and len(value) >= 2 \
                    and str(value[0]) == node_id:
                try:
                    slots.add(int(value[1]))
                except (TypeError, ValueError):
                    pass
    return slots


def _shared_prompt(shared, prompt):
    """Put the Iterator's shared prompt above a shot's prompt."""
    shared = (shared or "").strip()
    prompt = (prompt or "").strip()
    if not shared:
        return prompt
    if not prompt:
        return shared
    return shared + "\n\n" + prompt


class MiniMaxH3MotionClip(io.ComfyNode):
    @classmethod
    def define_schema(cls):
        return io.Schema(
            node_id="MiniMaxH3MotionClip",
            display_name="H3 Motion Clip",
            category="conditioning/minimax",
            description="One shot for H3 Motion Iterator: a prompt, a "
                        "duration, and any number of reference pictures.",
            inputs=[
                io.Float.Input("duration", default=5.0, min=0.0, max=3600.0,
                               step=0.1,
                               tooltip="Planned length of this shot in seconds. "
                                       "Carried with the shot; not sent to the "
                                       "model by itself."),
                io.String.Input("prompt", multiline=True, default="",
                                tooltip="What happens in this shot. <Picture n>, "
                                        "<Audio n> and <Video n> refer to "
                                        "image_<n-1>, audio_<n-1> and "
                                        "video_<n-1>, in order."),
                io.Boolean.Input("guard_anatomy", display_name="Anatomy",
                                 default=True, label_on="on", label_off="off",
                                 tooltip="Append the anatomy guardrail below "
                                         "this shot's prompt."),
                io.Boolean.Input("guard_text", display_name="Text",
                                 default=True, label_on="on", label_off="off",
                                 tooltip="Append the text guardrail below "
                                         "this shot's prompt."),
                io.Boolean.Input("guard_physics", display_name="Physics",
                                 default=True, label_on="on", label_off="off",
                                 tooltip="Append the physics guardrail below "
                                         "this shot's prompt."),
                io.Boolean.Input("guard_consistency", display_name="Consistency",
                                 default=True, label_on="on", label_off="off",
                                 tooltip="Append the consistency guardrail "
                                         "below this shot's prompt."),
                io.Boolean.Input("guard_camera", display_name="Camera",
                                 default=True, label_on="on", label_off="off",
                                 tooltip="Append the camera guardrail below "
                                         "this shot's prompt."),
                io.Autogrow.Input(
                    "images", optional=True,
                    tooltip="Reference pictures for this shot. Add as many as "
                            "needed; leave a slot unconnected to use no "
                            "picture there.",
                    template=io.Autogrow.TemplatePrefix(
                        input=io.Image.Input("image"),
                        prefix="image_", min=0, max=MAX_INPUTS),
                ),
                io.Autogrow.Input(
                    "audios", optional=True,
                    tooltip="Reference audio for this shot. Add as many as "
                            "needed; leave a slot unconnected to use no "
                            "audio there.",
                    template=io.Autogrow.TemplatePrefix(
                        input=io.Audio.Input("audio"),
                        prefix="audio_", min=0, max=MAX_INPUTS),
                ),
                io.Autogrow.Input(
                    "videos", optional=True,
                    tooltip="Reference video frames for this shot. Add as many "
                            "as needed; leave a slot unconnected to use no "
                            "video there.",
                    template=io.Autogrow.TemplatePrefix(
                        input=io.Image.Input("video"),
                        prefix="video_", min=0, max=MAX_INPUTS),
                ),
            ],
            outputs=[
                MotionClip.Output(display_name="clip"),
            ],
        )

    @classmethod
    def execute(cls, duration, prompt, guard_anatomy=True, guard_text=True,
                guard_physics=True, guard_consistency=True, guard_camera=True,
                images=None, audios=None, videos=None) -> io.NodeOutput:
        # duration rides with the shot for a later clip-length step.
        return io.NodeOutput({
            "duration": float(duration),
            "prompt": _guardrail_prompt(
                prompt, guard_anatomy, guard_text, guard_physics,
                guard_consistency, guard_camera),
            "images": images or {},
            "audios": audios or {},
            "videos": videos or {},
        })


class MiniMaxH3MotionIterator(io.ComfyNode):
    @classmethod
    def define_schema(cls):
        return io.Schema(
            node_id="MiniMaxH3MotionIterator",
            display_name="H3 Motion Iterator",
            category="conditioning/minimax",
            description="Picks the prompt and reference media for one clip "
                        "from a list of H3 Motion Clip nodes.",
            inputs=[
                io.Int.Input("clip_index", min=0, max=9999,
                             step=1, force_input=True,
                             tooltip="Selects clip_<clip_index>. Wire Load "
                                     "Latent's clip_index (0 for the first "
                                     "clip) or H3 Chain Prompt's clip_index (1 "
                                     "for the first clip) and number the "
                                     "Clip inputs to match."),
                io.String.Input("shared_prompt", default="", multiline=True,
                                tooltip="Placed at the top of every shot's "
                                        "prompt, followed by a blank line and "
                                        "the shot prompt."),
                io.Autogrow.Input(
                    "clips", optional=True,
                    template=io.Autogrow.TemplatePrefix(
                        input=MotionClip.Input("clip"),
                        prefix="clip_", min=0, max=100),
                ),
            ],
            hidden=[io.Hidden.prompt, io.Hidden.unique_id],
            outputs=[
                io.String.Output(display_name="prompt"),
                io.Int.Output(
                    display_name="clips",
                    tooltip="How many clip_<n> inputs are connected. Wire it "
                            "into H3 Motion Context Chain's clips field."),
                *_media_outputs(io.Image, "image", "picture", MAX_IMAGES),
                *_media_outputs(io.Audio, "audio", "audio", MAX_AUDIO),
                *_media_outputs(io.Image, "video", "video", MAX_VIDEO),
                io.Float.Output(
                    display_name="duration",
                    tooltip="This shot's planned length in seconds, from its "
                            "H3 Motion Clip."),
            ],
        )

    @classmethod
    def execute(cls, clip_index, shared_prompt, clips=None) -> io.NodeOutput:
        index = int(clip_index)
        name = "clip_%d" % index
        entries = clips or {}
        shot = entries.get(name)
        if shot is None:
            available = ", ".join(sorted(entries)) or "none"
            raise ValueError(
                "h3_motion_context: %s is not connected to H3 Motion "
                "Iterator (connected: %s). Wire that H3 Motion Clip "
                "node, or change clip_index." % (name, available))

        hidden = cls.hidden
        slots = _connected_output_slots(
            hidden.prompt, hidden.unique_id) if hidden else None
        image_end = 2 + MAX_IMAGES
        audio_end = image_end + MAX_AUDIO
        video_end = audio_end + MAX_VIDEO
        counts = None if slots is None else {
            "images": sum(1 for slot in slots if 2 <= slot < image_end),
            "audios": sum(1 for slot in slots
                          if image_end <= slot < audio_end),
            "videos": sum(1 for slot in slots
                          if audio_end <= slot < video_end),
        }
        for key, prefix, noun, limit in (
                ("images", "image", "picture", MAX_IMAGES),
                ("audios", "audio", "audio", MAX_AUDIO),
                ("videos", "video", "video", MAX_VIDEO)):
            if counts is None:
                break
            needed = _media_span(entries, key)
            count = counts[key]
            if needed > count:
                if needed <= limit:
                    hint = "Connect %s_%d on the Iterator" % (prefix, count)
                else:
                    hint = ("H3 Motion Iterator only exposes %s_0 to %s_%d"
                            % (prefix, prefix, limit - 1))
                raise ValueError(
                    "h3_motion_context: a H3 Motion Clip has %s inputs "
                    "connected up to %s_%d, but H3 Motion Iterator has %d "
                    "%s output(s) connected. %s, or disconnect the extra "
                    "Clip %s input(s)."
                    % (noun, prefix, needed - 1, count, noun, hint, noun))

        images = shot.get("images") or {}
        audios = shot.get("audios") or {}
        videos = shot.get("videos") or {}
        return io.NodeOutput(
            _shared_prompt(shared_prompt, shot["prompt"]), len(entries),
            *(images.get("image_%d" % i) for i in range(MAX_IMAGES)),
            *(audios.get("audio_%d" % i) for i in range(MAX_AUDIO)),
            *(videos.get("video_%d" % i) for i in range(MAX_VIDEO)),
            float(shot.get("duration") or 0.0))


NODE_CLASS_MAPPINGS = {
    "MiniMaxH3MotionClip": MiniMaxH3MotionClip,
    "MiniMaxH3MotionIterator": MiniMaxH3MotionIterator,
}
NODE_DISPLAY_NAME_MAPPINGS = {
    "MiniMaxH3MotionClip": "H3 Motion Clip",
    "MiniMaxH3MotionIterator": "H3 Motion Iterator",
}
