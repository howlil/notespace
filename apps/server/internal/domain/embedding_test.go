package domain

import (
	"math"
	"testing"
)

func TestVectorCodecAndCosine(t *testing.T) {
	v := NormalizeL2([]float32{3, 4, 0})
	if math.Abs(DotProduct(v, v)-1.0) > 1e-5 {
		t.Fatalf("expected unit norm, got dot=%f", DotProduct(v, v))
	}
	encoded := EncodeVectorLE(v)
	decoded := DecodeVectorLE(encoded)
	if len(decoded) != 3 || math.Abs(float64(decoded[0]-0.6)) > 1e-5 || math.Abs(float64(decoded[1]-0.8)) > 1e-5 {
		t.Fatalf("unexpected decoded vector: %v", decoded)
	}
	orth := NormalizeL2([]float32{0, 0, 5})
	if math.Abs(DotProduct(v, orth)) > 1e-6 {
		t.Fatalf("expected orthogonal vectors dot=0, got %f", DotProduct(v, orth))
	}
}

func TestReciprocalRankFusion(t *testing.T) {
	fused := ReciprocalRankFusion(DefaultRRFK,
		RRFList{Channel: "bm25", Weight: 1.0, IDs: []string{"docA", "docB", "docC"}},
		RRFList{Channel: "semantic", Weight: 1.0, IDs: []string{"docB", "docD", "docA"}},
	)
	if len(fused) != 4 {
		t.Fatalf("expected 4 unique docs, got %d", len(fused))
	}
	// docB is rank 2 + rank 1, docA is rank 1 + rank 3 -> docB must outrank docA.
	if fused[0].ID != "docB" || fused[1].ID != "docA" {
		t.Fatalf("expected docB then docA at top, got %+v", fused)
	}
	if len(fused[0].Signals) != 2 {
		t.Fatalf("expected docB to record both signals, got %v", fused[0].Signals)
	}
}

func TestEmbeddingProfiles_SufficiencyMargin_AndInt8Quantization(t *testing.T) {
	nomic := EmbeddingProfileForModel("ollama:nomic-embed-text")
	if nomic.QueryPrefix != "search_query: " || nomic.DocumentPrefix != "search_document: " {
		t.Fatalf("unexpected nomic profile: %+v", nomic)
	}
	e5 := EmbeddingProfileForModel("openai:multilingual-e5-base")
	if e5.QueryPrefix != "query: " || e5.DocumentPrefix != "passage: " || e5.SufficientCosine <= 0.50 {
		t.Fatalf("unexpected e5 profile: %+v", e5)
	}
	bge := EmbeddingProfileForModel("ollama:bge-m3")
	if bge.QueryPrefix != "" || bge.SufficientCosine < 0.45 {
		t.Fatalf("unexpected bge-m3 profile: %+v", bge)
	}

	// Anisotropic high-baseline space: top=0.62 but median=0.60 -> insufficient margin!
	if IsSemanticSignalSufficient(0.62, 0.60, 12, e5) {
		t.Fatalf("expected insufficient signal when top cosine barely exceeds scope median")
	}
	if !IsSemanticSignalSufficient(0.72, 0.58, 12, e5) {
		t.Fatalf("expected sufficient signal when top cosine clears both floor and median margin")
	}

	a := NormalizeL2([]float32{0.6, 0.8, 0.1, -0.3})
	b := NormalizeL2([]float32{0.55, 0.75, 0.2, -0.25})
	exact := DotProduct(a, b)
	qa, sa := QuantizeVectorInt8(a)
	qb, sb := QuantizeVectorInt8(b)
	approx := DotProductInt8(qa, sa, qb, sb)
	if math.Abs(exact-approx) > 0.02 {
		t.Fatalf("int8 dot product drifted too far: exact=%.4f approx=%.4f", exact, approx)
	}
}
