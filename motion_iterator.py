"""H3 Motion Iterator: pick a shot's prompt and reference pictures.

A Clip node describes one clip: a prompt, a duration, and up to four
optional IMAGE inputs. Any number of Clips can be wired into an
Iterator's ``clip_0``, ``clip_1`` ... inputs; the Iterator takes a
``clip_index`` and hands back the prompt and pictures for that clip.

The Iterator's outputs go straight into MiniMax H3 Reference to Video:

    H3 Motion Clip (shot 0) --\
    H3 Motion Clip (shot 1) ---> H3 Motion Iterator -> prompt
    H3 Motion Clip (shot 2) --/                     -> image_0
                                                    -> image_1
                                                    -> image_2
                                                    -> image_3

``clip_index`` selects ``clip_<clip_index>`` by name, so a graph can
use Load Latent's clip_index (0 for the first clip) or H3 Chain Prompt's
clip_index (1 for the first clip) by numbering the Clip inputs the
same way. ``style`` is applied to every shot's prompt.
"""

from comfy_api.latest import io

MotionClip = io.Custom("H3_MOTION_CLIP")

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


def _style_prompt(style, prompt):
    """Put the Iterator's style on a shot's prompt.

    ``{prompt}`` in the style places the shot prompt explicitly; otherwise
    the style is put in front of it. Empty halves contribute nothing.
    """
    style = (style or "").strip()
    prompt = (prompt or "").strip()
    if not style:
        return prompt
    if "{prompt}" in style:
        return style.replace("{prompt}", prompt).strip()
    if not prompt:
        return style
    return "%s, %s" % (style, prompt)


class MiniMaxH3MotionClip(io.ComfyNode):
    @classmethod
    def define_schema(cls):
        return io.Schema(
            node_id="MiniMaxH3MotionClip",
            display_name="H3 Motion Clip",
            category="conditioning/minimax",
            description="One shot for H3 Motion Iterator: a prompt, a "
                        "duration, and up to four reference pictures.",
            inputs=[
                io.Float.Input("duration", default=5.0, min=0.0, max=3600.0,
                               step=0.1,
                               tooltip="Planned length of this shot in seconds. "
                                       "Carried with the shot; not sent to the "
                                       "model by itself."),
                io.String.Input("prompt", multiline=True, default="",
                                tooltip="What happens in this shot. <Picture 1> "
                                        "to <Picture 4> refer to image_0 to "
                                        "image_3, in order."),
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
                    tooltip="Up to four reference pictures for this shot. "
                            "Leave a slot unconnected to use no picture "
                            "there.",
                    template=io.Autogrow.TemplatePrefix(
                        input=io.Image.Input("image"),
                        prefix="image_", min=0, max=4),
                ),
            ],
            outputs=[
                MotionClip.Output(display_name="clip"),
            ],
        )

    @classmethod
    def execute(cls, duration, prompt, guard_anatomy=True, guard_text=True,
                guard_physics=True, guard_consistency=True, guard_camera=True,
                images=None) -> io.NodeOutput:
        # duration rides with the shot for a later clip-length step.
        return io.NodeOutput({
            "duration": float(duration),
            "prompt": _guardrail_prompt(
                prompt, guard_anatomy, guard_text, guard_physics,
                guard_consistency, guard_camera),
            "images": images or {},
        })


class MiniMaxH3MotionIterator(io.ComfyNode):
    @classmethod
    def define_schema(cls):
        return io.Schema(
            node_id="MiniMaxH3MotionIterator",
            display_name="H3 Motion Iterator",
            category="conditioning/minimax",
            description="Picks the prompt and reference pictures for one clip "
                        "from a list of H3 Motion Clip nodes.",
            inputs=[
                io.Int.Input("clip_index", min=0, max=9999,
                             step=1, force_input=True,
                             tooltip="Selects clip_<clip_index>. Wire Load "
                                     "Latent's clip_index (0 for the first "
                                     "clip) or H3 Chain Prompt's clip_index (1 "
                                     "for the first clip) and number the "
                                     "Clip inputs to match."),
                io.String.Input("style", default="", multiline=True,
                                tooltip="Applied to every shot's prompt. Use "
                                        "{prompt} to place the shot prompt "
                                        "yourself; otherwise the style is put "
                                        "in front of it."),
                io.Autogrow.Input(
                    "clips", optional=True,
                    template=io.Autogrow.TemplatePrefix(
                        input=MotionClip.Input("clip"),
                        prefix="clip_", min=0, max=100),
                ),
            ],
            outputs=[
                io.String.Output(display_name="prompt"),
                io.Image.Output(
                    display_name="image_0",
                    tooltip="First reference picture for this shot. Nothing "
                            "when the shot has no first picture."),
                io.Image.Output(
                    display_name="image_1",
                    tooltip="Second reference picture for this shot. Nothing "
                            "when the shot has no second picture."),
                io.Image.Output(
                    display_name="image_2",
                    tooltip="Third reference picture for this shot. Nothing "
                            "when the shot has no third picture."),
                io.Image.Output(
                    display_name="image_3",
                    tooltip="Fourth reference picture for this shot. Nothing "
                            "when the shot has no fourth picture."),
                io.Int.Output(
                    display_name="clips",
                    tooltip="How many clip_<n> inputs are connected. Wire it "
                            "into H3 Motion Context Chain's clips field."),
            ],
        )

    @classmethod
    def execute(cls, clip_index, style, clips=None) -> io.NodeOutput:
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
        images = shot.get("images") or {}
        return io.NodeOutput(_style_prompt(style, shot["prompt"]),
                             images.get("image_0"), images.get("image_1"),
                             images.get("image_2"), images.get("image_3"),
                             len(entries))


NODE_CLASS_MAPPINGS = {
    "MiniMaxH3MotionClip": MiniMaxH3MotionClip,
    "MiniMaxH3MotionIterator": MiniMaxH3MotionIterator,
}
NODE_DISPLAY_NAME_MAPPINGS = {
    "MiniMaxH3MotionClip": "H3 Motion Clip",
    "MiniMaxH3MotionIterator": "H3 Motion Iterator",
}
