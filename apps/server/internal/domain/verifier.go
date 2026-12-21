package domain

import (
	"encoding/json"
	"fmt"
	"strings"
	"unicode"
)

// ChunkFreshness describes live storage state for a chunk's owning entity at verification time.
type ChunkFreshness struct {
	Exists          bool
	Trashed         bool
	CurrentRevision int
	CurrentSHA256   string
}

type VerifiedAIResult struct {
	Status      string
	ContentText string
	Structured  AIStructuredAnswer
	Citations   []AICitation
}

// ExtractJSONObject tolerantly locates the outermost balanced JSON object inside raw CLI output
// (stripping markdown fences or wrapper logs) without executing or trusting external text.
func ExtractJSONObject(raw string) (string, bool) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", false
	}

	// Fast path: raw is already a JSON object.
	if strings.HasPrefix(trimmed, "{") && json.Valid([]byte(trimmed)) {
		return trimmed, true
	}

	// Scan for balanced top-level `{ ... }` candidates and return the first valid JSON object
	// (preferring one that looks like our response schema if multiple objects appear in CLI logs).
	var candidates []string
	inString := false
	escaped := false
	depth := 0
	start := -1

	for i := 0; i < len(trimmed); i++ {
		ch := trimmed[i]
		if inString {
			if escaped {
				escaped = false
				continue
			}
			if ch == '\\' {
				escaped = true
				continue
			}
			if ch == '"' {
				inString = false
			}
			continue
		}
		switch ch {
		case '"':
			inString = true
		case '{':
			if depth == 0 {
				start = i
			}
			depth++
		case '}':
			if depth > 0 {
				depth--
				if depth == 0 && start >= 0 {
					cand := trimmed[start : i+1]
					if json.Valid([]byte(cand)) {
						candidates = append(candidates, cand)
					}
					start = -1
				}
			}
		}
	}

	if len(candidates) == 0 {
		return "", false
	}
	for _, cand := range candidates {
		if strings.Contains(cand, `"claims"`) || strings.Contains(cand, `"status"`) || strings.Contains(cand, `"generalClaims"`) {
			return cand, true
		}
	}
	return candidates[len(candidates)-1], true
}

// VerifyAIResponse performs Layer 4 deterministic verification with strict fail-closed abstention:
//  1. Extracts & parses structured JSON (fail-closed on malformed JSON for grounded modes).
//  2. Validates every cited EvidenceID exists in the retrieved evidence set.
//  3. Verifies live freshness (not trashed, revision & source SHA still match).
//  4. Verifies quote grounding against cited chunk content.
//  5. Enforces strict mode rules (no generalClaims in library/whiteboard/selected modes;
//     abstain if 0 valid grounded claims survive).
func VerifyAIResponse(
	rawOutput string,
	scope RetrievalScope,
	evidence []EvidenceChunk,
	liveFreshness map[string]ChunkFreshness,
) VerifiedAIResult {
	// General mode does not ground against library evidence.
	if scope.Mode == ScopeGeneral {
		return verifyGeneralModeResponse(rawOutput)
	}

	jsonStr, ok := ExtractJSONObject(rawOutput)
	if !ok {
		return failClosedAbstention(scope, evidence, "invalid_json",
			"Provider returned an unparseable response; abstained to prevent unverified claims.")
	}

	var parsed AIStructuredAnswer
	if err := json.Unmarshal([]byte(jsonStr), &parsed); err != nil {
		return failClosedAbstention(scope, evidence, "invalid_json",
			"Provider returned malformed JSON; abstained to prevent unverified claims.")
	}

	evidenceByID := make(map[string]EvidenceChunk, len(evidence))
	for _, ev := range evidence {
		evidenceByID[strings.ToUpper(strings.TrimSpace(ev.EvidenceID))] = ev
	}

	isChunkFresh := func(ev EvidenceChunk) bool {
		if liveFreshness == nil {
			return true
		}
		state, tracked := liveFreshness[ev.ChunkID]
		if !tracked {
			return true
		}
		if !state.Exists || state.Trashed {
			return false
		}
		if ev.SourceRevision > 0 && state.CurrentRevision > 0 && state.CurrentRevision != ev.SourceRevision {
			return false
		}
		if ev.SourceSHA256 != "" && state.CurrentSHA256 != "" && state.CurrentSHA256 != ev.SourceSHA256 {
			return false
		}
		return true
	}

	validClaims := make([]AIClaim, 0, len(parsed.Claims))
	droppedClaims := 0
	citedOrder := make([]string, 0, len(evidence))
	citedSeen := make(map[string]bool, len(evidence))
	bestQuoteByEvidence := make(map[string]string, len(evidence))

	for _, claim := range parsed.Claims {
		text := strings.TrimSpace(claim.Text)
		if text == "" {
			continue
		}
		var validIDs []string
		seenInClaim := map[string]bool{}
		for _, rawID := range claim.Evidence {
			id := strings.ToUpper(strings.TrimSpace(strings.Trim(rawID, "[]")))
			if id == "" || seenInClaim[id] {
				continue
			}
			ev, exists := evidenceByID[id]
			if !exists || !isChunkFresh(ev) {
				continue
			}
			seenInClaim[id] = true
			validIDs = append(validIDs, id)
		}
		if len(validIDs) == 0 {
			droppedClaims++
			continue
		}

		verifiedQuote := ""
		if q := strings.TrimSpace(claim.Quote); q != "" {
			for _, id := range validIDs {
				if quoteGroundedInChunk(q, evidenceByID[id].Content) {
					verifiedQuote = TruncateRunes(q, 240)
					if bestQuoteByEvidence[id] == "" {
						bestQuoteByEvidence[id] = verifiedQuote
					}
					break
				}
			}
		}

		for _, id := range validIDs {
			if !citedSeen[id] {
				citedSeen[id] = true
				citedOrder = append(citedOrder, id)
			}
		}
		validClaims = append(validClaims, AIClaim{
			Text:     text,
			Evidence: validIDs,
			Quote:    verifiedQuote,
		})
	}

	var generalClaims []AIGeneralClaim
	if scope.Mode == ScopeHybrid {
		for _, gc := range parsed.GeneralClaims {
			if t := strings.TrimSpace(gc.Text); t != "" {
				generalClaims = append(generalClaims, AIGeneralClaim{Text: t})
			}
		}
	}

	missing := make([]string, 0, len(parsed.MissingInformation))
	for _, m := range parsed.MissingInformation {
		if t := strings.TrimSpace(m); t != "" {
			missing = append(missing, t)
		}
	}

	citations := make([]AICitation, 0, len(citedOrder))
	for _, id := range citedOrder {
		ev := evidenceByID[id]
		quote := bestQuoteByEvidence[id]
		if quote == "" {
			quote = TruncateRunes(strings.TrimSpace(ev.Content), 200)
		}
		citations = append(citations, AICitation{
			EvidenceLabel:  ev.EvidenceID,
			ChunkID:        ev.ChunkID,
			SourceKind:     ev.SourceKind,
			WorkspaceID:    ev.WorkspaceID,
			NoteID:         ev.NoteID,
			ElementID:      ev.ElementID,
			BlockIDs:       cloneStringSlice(ev.BlockIDs),
			PageNumber:     ev.PageNumber,
			StartSeconds:   ev.StartSeconds,
			Title:          ev.Title,
			Quote:          quote,
			SourceRevision: ev.SourceRevision,
			SourceSHA256:   ev.SourceSHA256,
		})
	}

	// Determine verified status (strict fail-closed).
	status := AIStatusSupported
	verificationFailure := ""
	switch {
	case scope.Mode == ScopeHybrid:
		if len(validClaims) == 0 && len(generalClaims) == 0 {
			status = AIStatusInsufficient
			if droppedClaims > 0 {
				verificationFailure = "all_claims_unverified"
			}
		} else if len(validClaims) == 0 {
			status = AIStatusGeneral
		} else if len(missing) > 0 || strings.EqualFold(parsed.Status, AIStatusPartial) {
			status = AIStatusPartial
		}
	default:
		if len(validClaims) == 0 {
			status = AIStatusInsufficient
			if droppedClaims > 0 {
				verificationFailure = "all_claims_unverified"
			}
			if len(missing) == 0 {
				missing = []string{defaultAbstentionMessage(scope, len(evidence))}
			}
		} else if len(missing) > 0 || strings.EqualFold(parsed.Status, AIStatusPartial) {
			status = AIStatusPartial
		}
	}

	structured := AIStructuredAnswer{
		Status:              status,
		Claims:              validClaims,
		GeneralClaims:       generalClaims,
		MissingInformation:  missing,
		DroppedClaims:       droppedClaims,
		VerificationFailure: verificationFailure,
	}

	return VerifiedAIResult{
		Status:      status,
		ContentText: renderVerifiedContentText(structured),
		Structured:  structured,
		Citations:   citations,
	}
}

// BuildPreLLMAbstention constructs an immediate Layer 5 abstention response
// when retrieval found insufficient evidence so no CLI call is wasted.
func BuildPreLLMAbstention(scope RetrievalScope, evidence []EvidenceChunk) VerifiedAIResult {
	msg := defaultAbstentionMessage(scope, len(evidence))
	structured := AIStructuredAnswer{
		Status:             AIStatusInsufficient,
		Claims:             []AIClaim{},
		MissingInformation: []string{msg},
	}
	return VerifiedAIResult{
		Status:      AIStatusInsufficient,
		ContentText: msg,
		Structured:  structured,
		Citations:   []AICitation{},
	}
}

func verifyGeneralModeResponse(rawOutput string) VerifiedAIResult {
	if jsonStr, ok := ExtractJSONObject(rawOutput); ok {
		var parsed AIStructuredAnswer
		if err := json.Unmarshal([]byte(jsonStr), &parsed); err == nil {
			var gcs []AIGeneralClaim
			for _, gc := range parsed.GeneralClaims {
				if t := strings.TrimSpace(gc.Text); t != "" {
					gcs = append(gcs, AIGeneralClaim{Text: t})
				}
			}
			for _, c := range parsed.Claims {
				if t := strings.TrimSpace(c.Text); t != "" {
					gcs = append(gcs, AIGeneralClaim{Text: t})
				}
			}
			if len(gcs) > 0 {
				structured := AIStructuredAnswer{
					Status:        AIStatusGeneral,
					Claims:        []AIClaim{},
					GeneralClaims: gcs,
				}
				return VerifiedAIResult{
					Status:      AIStatusGeneral,
					ContentText: renderVerifiedContentText(structured),
					Structured:  structured,
					Citations:   []AICitation{},
				}
			}
		}
	}

	plain := strings.TrimSpace(rawOutput)
	if plain == "" {
		structured := AIStructuredAnswer{
			Status:             AIStatusInsufficient,
			Claims:             []AIClaim{},
			MissingInformation: []string{"Provider returned an empty response."},
		}
		return VerifiedAIResult{
			Status:      AIStatusInsufficient,
			ContentText: structured.MissingInformation[0],
			Structured:  structured,
			Citations:   []AICitation{},
		}
	}
	structured := AIStructuredAnswer{
		Status:        AIStatusGeneral,
		Claims:        []AIClaim{},
		GeneralClaims: []AIGeneralClaim{{Text: plain}},
	}
	return VerifiedAIResult{
		Status:      AIStatusGeneral,
		ContentText: plain,
		Structured:  structured,
		Citations:   []AICitation{},
	}
}

func failClosedAbstention(scope RetrievalScope, evidence []EvidenceChunk, reason, detail string) VerifiedAIResult {
	missing := []string{detail}
	if len(evidence) > 0 {
		missing = append(missing, fmt.Sprintf("Found %d potentially relevant excerpt(s) in %s scope below for manual review.", len(evidence), scope.Mode))
	}
	structured := AIStructuredAnswer{
		Status:              AIStatusInsufficient,
		Claims:              []AIClaim{},
		MissingInformation:  missing,
		VerificationFailure: reason,
	}
	return VerifiedAIResult{
		Status:      AIStatusInsufficient,
		ContentText: strings.Join(missing, " "),
		Structured:  structured,
		Citations:   []AICitation{},
	}
}

func defaultAbstentionMessage(scope RetrievalScope, evidenceCount int) string {
	if evidenceCount == 0 {
		return fmt.Sprintf("Belum ditemukan bukti yang cukup dalam scope %s untuk menjawab pertanyaan ini.", scope.Mode)
	}
	return fmt.Sprintf("Ditemukan %d potongan catatan terkait dalam scope %s, tetapi belum cukup kuat untuk memastikan jawabannya tanpa asumsi.", evidenceCount, scope.Mode)
}

func quoteGroundedInChunk(quote, chunkContent string) bool {
	nq := normalizeCompareText(quote)
	nc := normalizeCompareText(chunkContent)
	if nq == "" || nc == "" {
		return false
	}
	if strings.Contains(nc, nq) {
		return true
	}
	qTokens := strings.Fields(nq)
	if len(qTokens) == 0 {
		return false
	}
	cSet := make(map[string]struct{})
	for _, tok := range strings.Fields(nc) {
		cSet[tok] = struct{}{}
	}
	matched := 0
	for _, tok := range qTokens {
		if _, ok := cSet[tok]; ok {
			matched++
		}
	}
	return float64(matched)/float64(len(qTokens)) >= 0.75
}

func normalizeCompareText(s string) string {
	var sb strings.Builder
	lastSpace := true
	for _, r := range strings.ToLower(s) {
		if unicode.IsLetter(r) || unicode.IsDigit(r) {
			sb.WriteRune(r)
			lastSpace = false
		} else if !lastSpace {
			sb.WriteByte(' ')
			lastSpace = true
		}
	}
	return strings.TrimSpace(sb.String())
}

func renderVerifiedContentText(s AIStructuredAnswer) string {
	var lines []string
	for _, c := range s.Claims {
		refs := make([]string, len(c.Evidence))
		for i, id := range c.Evidence {
			refs[i] = "[" + id + "]"
		}
		lines = append(lines, strings.TrimSpace(c.Text)+" "+strings.Join(refs, ""))
	}
	for _, gc := range s.GeneralClaims {
		lines = append(lines, strings.TrimSpace(gc.Text))
	}
	if len(s.MissingInformation) > 0 {
		lines = append(lines, strings.Join(s.MissingInformation, " "))
	}
	return strings.TrimSpace(strings.Join(lines, "\n\n"))
}
