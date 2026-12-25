"""Shrinks the speech model from 1.2 GB to about 190 MB so that a browser can run it.

  pip install torch transformers onnx onnxruntime onnxscript
  hf download ctl/wav2vec2-large-xlsr-cantonese --local-dir models/char-ctc     (the full 1.2 GB model, only needed for this)
  python online/make_model.py <output folder>

1. Convert the model to ONNX.  2. Store the big tables with 4 bits per number instead of 32.  3. Store the rest with 16 bits.
Also writes online/selftest.*, a 3-second public clip and the output it should give. The website uses it to check a device before trusting it.
"""
import json
import sys
from pathlib import Path

import numpy as np
import onnx
import onnxruntime
import soundfile as sf
import torch
from onnx import TensorProto, helper, numpy_helper
from onnxruntime.quantization.matmul_nbits_quantizer import MatMulNBitsQuantizer
from transformers import Wav2Vec2ForCTC

ROOT = Path(__file__).resolve().parent.parent


class Logits(torch.nn.Module):
    def __init__(self, model):
        super().__init__()
        self.model = model

    def forward(self, audio):
        return self.model(audio).logits


def convert(path):
    model = Wav2Vec2ForCTC.from_pretrained(ROOT / "models/char-ctc", attn_implementation="eager").eval()
    torch.nn.utils.parametrize.remove_parametrizations(model.wav2vec2.encoder.pos_conv_embed.conv, "weight")
    length = torch.export.Dim("samples", min=6400, max=400000)
    with torch.no_grad():
        torch.onnx.export(Logits(model), (torch.randn(1, 48000),), str(path), input_names=["audio"], output_names=["logits"],
                          dynamic_shapes={"audio": {1: length}}, opset_version=18, dynamo=True, external_data=True)


def shrink(path, out):
    q = MatMulNBitsQuantizer(onnx.load(path), bits=4, block_size=32, is_symmetric=True, accuracy_level=4)
    q.process()
    model = q.model.model
    keep, casts = [], []
    for t in model.graph.initializer:
        if t.data_type == TensorProto.FLOAT and np.prod(t.dims) > 20000:
            keep.append(numpy_helper.from_array(numpy_helper.to_array(t).astype(np.float16), t.name + "_h"))
            casts.append(helper.make_node("Cast", [t.name + "_h"], [t.name], to=TensorProto.FLOAT))
        else:
            keep.append(t)
    nodes = casts + list(model.graph.node)
    del model.graph.initializer[:], model.graph.node[:], model.graph.value_info[:]
    model.graph.initializer.extend(keep)
    model.graph.node.extend(nodes)
    clean(model)
    onnx.save(model, out)


def clean(model):
    """Drop the converter's notes, which contain folder paths from the computer that made the file."""
    g = model.graph
    for x in (model, g, *g.node, *g.initializer, *g.input, *g.output, *model.functions):
        x.doc_string = ""
        del x.metadata_props[:]
    assert b"/Users/" not in model.SerializeToString() and b"/home/" not in model.SerializeToString()


def selftest(model):
    audio, rate = sf.read(ROOT / "data/public_clips/1587.wav", dtype="float32")
    assert rate == 16000 and audio.ndim == 1
    audio = np.round(audio[16000:64000] / np.abs(audio).max() * 32000).astype(np.int16)  # from the middle, where there is speech
    scale = float(audio.std())
    assert scale > 500
    logits = onnxruntime.InferenceSession(model).run(None, {"audio": (audio / scale).astype(np.float32)[None]})[0][0]
    audio.astype("<i2").tofile(ROOT / "online/selftest.bin")
    (ROOT / "online/selftest.json").write_text(json.dumps({"clip": "Google FLEURS 1587, CC BY 4.0, seconds 1 to 4", "scale": scale, "top": logits.argmax(1).tolist()}))


if __name__ == "__main__":
    out = Path(sys.argv[1])
    if "--selftest-only" not in sys.argv:
        convert(out / "full.onnx")
        shrink(out / "full.onnx", out / "web.onnx")
    selftest(out / "web.onnx")
