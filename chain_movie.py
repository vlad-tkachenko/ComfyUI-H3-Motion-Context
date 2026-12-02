"""H3 Chain Movie: join a finished chain at its own resolution.

EXPERIMENTAL

Reads the clips of a chain saved by H3 Motion Context Save Latent and
joins them into one movie, with the same picture and sound cuts H3 Chain
Upscale's movie uses:

    picture   drops the previous clip's overlapping tail and keeps this
              clip's head.
    sound     keeps the previous clip's tail, cuts this clip's head, and
              fades the two together over the first few hundredths of a
              second.

No upscaler, no model and no refine: every clip is decoded from its
latent, so the movie comes out at the chain's own resolution. Use H3
Chain Upscale instead when you want the movie at a higher resolution.

The pin length and the Geiru drop are read from the chain when Save
Latent recorded them; the node's settings are only the fallback for
chains saved without them.

Everything lands in output_folder, or output/h3_chain_movie/<chain
folder>/ when that is empty. A stopped run resumes decoding where it
stopped. A clip that changed, or the clip after it (whose head was
decoded with a lead-in from it), is decoded again.
"""

import logging
import os
import shutil

from . import upscale_plan as plan
from .refine_blend import pixel_frames, steps_for_frames
from .upscale_pass import (
    AUDIO_KBPS,
    CRF_DEFAULT,
    ENCODER_SPEEDS,
    GEIRU_DROP,
    _chain_paths,
    _chain_record,
    _encode_from,
    _frames_dir,
    join_movie,
)

_LOG = logging.getLogger("h3_motion_context")

PREFIX = "h3_motion_context: chain movie"
ROOT = "h3_chain_movie"
SUFFIX = "_movie"


def _holds_upscale(root):
    """True when root already holds an H3 Chain Upscale's clip folders."""
    if not os.path.isdir(root):
        return False
    for name in os.listdir(root):
        if not plan.CLIP_DIR.match(name):
            continue
        if os.path.isfile(os.path.join(root, name, "manifest.json")):
            return True
    return False


def _drop_changed_frames(root, latents):
    """Forget decoded frames whose latent changed.

    A clip's frames come from its latent. The clip after it is decoded with
    a lead-in from those same latent steps, so its frames go too when this
    one changes. The record is written before decoding, so a stopped run
    resumes instead of starting over.
    """
    record_path = os.path.join(root, "frames.json")
    known = plan.read_json(record_path)
    changed = []
    for index, latent in enumerate(latents, start=1):
        stamp = plan.stamp(latent)
        if known.get(str(index)) != stamp:
            changed.append(index)
            known[str(index)] = stamp
    plan.write_json(record_path, known)
    for index in changed:
        # the changed clip, and the one whose lead-in used it
        for affected in (index, index + 1):
            if affected <= len(latents):
                shutil.rmtree(_frames_dir(root, affected), ignore_errors=True)


class MiniMaxH3ChainMovie:
    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "vae": ("VAE", {
                    "tooltip": "The H3 video VAE. Each clip is decoded from "
                               "its saved latent and then joined."}),
                "chain_folder": ("STRING", {
                    "default": "h3_context",
                    "tooltip": "The chain to join, under ComfyUI's output "
                               "folder: the folder Save Latent wrote to, or "
                               "another Chain Upscale's output folder."}),
                "output_folder": ("STRING", {
                    "default": "",
                    "tooltip": "Where the movie goes, under ComfyUI's output "
                               "folder. Empty: h3_chain_movie/<chain name>. "
                               "Use a folder of its own, not Chain "
                               "Upscale's."}),
                "pin_length": (list(plan.PIN_LENGTHS), {
                    "default": "22",
                    "tooltip": "Only used when the chain did not record it. "
                               "Set it to the context_length the chain was "
                               "made with."}),
                "geiru_drop_last": (list(GEIRU_DROP), {
                    "default": "off",
                    "tooltip": "Read from the chain when it records it. Set "
                               "it by hand only for chains that do not, such "
                               "as ones made with Geiru Context: 17 if the "
                               "chain used drop_last 17, off otherwise."}),
                "sound": (list(plan.SOUND), {
                    "default": "chain audio",
                    "tooltip": "chain audio: the chain's own sound, needs "
                               "audio_vae. silent: no sound. A wired "
                               "soundtrack replaces the movie's sound either "
                               "way."}),
                "codec": (list(plan.CODECS), {
                    "default": "H.264",
                    "tooltip": "H.264 plays almost everywhere. H.265 makes "
                               "smaller files but encodes slower. ProRes "
                               "makes a large, near lossless .mov for editing "
                               "software and ignores CRF, Speed and Audio."}),
                "crf": ("INT", {
                    "default": CRF_DEFAULT, "min": 0, "max": 51,
                    "tooltip": "Picture quality. Lower is better and makes "
                               "bigger files. 23 is a quick draft. Avoid 0: "
                               "huge files that many players will not play."}),
                "encoder_speed": (list(ENCODER_SPEEDS), {
                    "default": "slow",
                    "tooltip": "CPU encoding only. Slower makes smaller "
                               "files at the same quality."}),
                "audio_kbps": (list(AUDIO_KBPS), {
                    "default": "320",
                    "tooltip": "Sound quality. 192 is fine for sharing, 320 "
                               "is the best."}),
                "keep_frames": ("BOOLEAN", {
                    "default": True, "label_on": "keep", "label_off": "delete",
                    "tooltip": "Keep the PNG frames after the movie is made. "
                               "Deleting saves disk space, but changing a "
                               "Video setting later means decoding again."}),
                "gpu_encode": ("BOOLEAN", {
                    "default": True, "label_on": "on", "label_off": "off",
                    "tooltip": "Encode on an NVIDIA card when possible. Much "
                               "faster on long chains. Falls back to the CPU "
                               "if it fails. Switching it re-encodes."}),
            },
            "optional": {
                "audio_vae": ("VAE", {
                    "tooltip": "The H3 audio VAE. Needed for chain audio."}),
                "soundtrack": ("AUDIO", {
                    "tooltip": "An audio file to use as the movie's sound "
                               "instead of the chain's. Cut or padded to "
                               "fit."}),
            },
        }

    RETURN_TYPES = ("STRING", "VIDEO")
    RETURN_NAMES = ("video_path", "video")
    OUTPUT_TOOLTIPS = (
        "The joined movie, at the chain's own resolution.",
        "The same movie, for nodes that take VIDEO.",
    )
    FUNCTION = "run"
    OUTPUT_NODE = True
    CATEGORY = "latent/minimax"
    DESCRIPTION = (
        "Experimental. Joins a finished low-res chain's latents into one "
        "movie at the chain's own resolution, with the same seamless cuts "
        "as H3 Chain Upscale's movie. No upscaling.")

    @classmethod
    def IS_CHANGED(cls, **kwargs):
        # the work depends on files on disk, which the node checks itself
        return float("NaN")

    def run(self, vae, chain_folder, output_folder, pin_length,
            geiru_drop_last, sound, codec, crf, encoder_speed, audio_kbps,
            keep_frames, gpu_encode, audio_vae=None, soundtrack=None):
        from comfy_api.input_impl import VideoFromFile

        low, root = _chain_paths(chain_folder, output_folder, ROOT)
        if os.path.normcase(os.path.realpath(root)) == os.path.normcase(
                os.path.realpath(low)):
            raise ValueError(
                "%s: output_folder must be a different folder from the chain "
                "itself. Leave it empty for output/%s/<chain folder>."
                % (PREFIX, ROOT))
        kind, found = plan.chain_kind(low)
        n = plan.chain_length(found)
        if n == 0:
            raise FileNotFoundError(
                "%s: no clips in %s. A chain folder holds "
                "*_00001.safetensors and on." % (PREFIX, low))
        if _holds_upscale(root):
            raise ValueError(
                "%s: %s already holds an H3 Chain Upscale. Pick another "
                "output_folder; the unscaled movie must not share the "
                "upscale's frames." % (PREFIX, root))

        # the pin and the Geiru drop recorded in the chain win; the node's
        # settings are the fallback for chains saved without them
        recorded, problem = plan.chain_pin(kind, found, n)
        if problem:
            raise ValueError("%s: %s" % (PREFIX, problem))
        overlap = recorded if recorded is not None else int(pin_length)
        if recorded is not None and recorded != int(pin_length):
            _LOG.info("%s: using the %d frame pin recorded in the chain, "
                      "not the %s frame Pin setting", PREFIX, recorded,
                      pin_length)
        if steps_for_frames(overlap) is None:
            raise ValueError("%s: pin_length must be 5, 22, 39 or 56."
                             % PREFIX)

        recorded_drop, problem = plan.chain_drop(found, n)
        if problem:
            raise ValueError("%s: %s" % (PREFIX, problem))
        setting_drop = GEIRU_DROP.get(str(geiru_drop_last), 0)
        drop = recorded_drop if recorded_drop is not None else setting_drop
        if recorded_drop is not None and recorded_drop != setting_drop:
            _LOG.info("%s: using the Geiru drop recorded in the chain (%s), "
                      "not the Geiru drop setting (%s)", PREFIX,
                      recorded_drop or "off", geiru_drop_last)

        latents = [found[i] for i in range(1, n + 1)]
        try:
            shapes = [plan.latent_video_shape(path) for path in latents]
        except (OSError, ValueError) as error:
            raise ValueError("%s: could not read the chain's clips: %s"
                             % (PREFIX, error))
        size = tuple(shapes[0][1:])
        if any(tuple(shape[1:]) != size for shape in shapes):
            raise ValueError(
                "%s: the chain mixes clip sizes (%s). A movie has to be one "
                "size." % (PREFIX, ", ".join(
                    "%dx%d" % (shape[2] * 16, shape[1] * 16)
                    for shape in shapes)))
        frame_counts = [pixel_frames(shape[0]) for shape in shapes]

        if sound == "chain audio" and audio_vae is None:
            raise ValueError(
                "%s: sound is chain audio but audio_vae is not wired. Wire "
                "the H3 audio VAE, or set sound to silent." % PREFIX)
        if codec not in plan.CODECS:
            raise ValueError("%s: unknown codec." % PREFIX)
        encode = _encode_from({"codec": codec, "crf": crf,
                               "encoder_speed": encoder_speed,
                               "audio_kbps": audio_kbps,
                               "gpu_encode": bool(gpu_encode)})
        if encode is None:
            raise ValueError(
                "%s: CRF must be 0 to 51, with a listed Speed and Audio."
                % PREFIX)

        os.makedirs(root, exist_ok=True)
        record_path, _ = _chain_record(root, low)
        _drop_changed_frames(root, latents)
        # a chain of one clip has no join, so its pin and drop must not
        # shrink the only clip (or reject a clip shorter than the pin)
        join_overlap = overlap if n > 1 else 0
        join_drop = drop if n > 1 else 0
        movie = join_movie(
            root, record_path, latents, frame_counts, join_overlap, vae,
            audio_vae, sound, soundtrack, codec, encode, int(crf),
            encoder_speed, audio_kbps, keep_frames, bool(gpu_encode),
            lambda stage: _LOG.info("%s: %s", PREFIX, stage),
            drop=join_drop, suffix=SUFFIX)
        return {"ui": {"text": [movie]},
                "result": (movie, VideoFromFile(movie))}


NODE_CLASS_MAPPINGS = {
    "MiniMaxH3ChainMovie": MiniMaxH3ChainMovie,
}

NODE_DISPLAY_NAME_MAPPINGS = {
    "MiniMaxH3ChainMovie": "H3 Chain Movie (experimental)",
}
