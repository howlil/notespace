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
