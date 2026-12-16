package transcript

import (
	"bytes"
	"context"
	"encoding/json"
	"encoding/xml"
	"errors"
	"fmt"
	"html"
	"io"
	"mime/multipart"
	"net"
	"net/http"
	"net/textproto"
	"net/url"
	"regexp"
	"strings"

	"github.com/howlil/notespace/apps/server/internal/domain"
	"github.com/howlil/notespace/apps/server/internal/domain/apperr"
)

const DefaultYouTubeOrigin = "https://www.youtube.com"

var youtubeIDPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{6,32}$`)

type Source struct {
	client        *http.Client
	youtubeOrigin string
}

func NewSource(client *http.Client, youtubeOrigin string) *Source {
	if client == nil {
		client = http.DefaultClient
	}
	origin := strings.TrimRight(strings.TrimSpace(youtubeOrigin), "/")
	if origin == "" {
		origin = DefaultYouTubeOrigin
	}
	return &Source{
		client:        client,
		youtubeOrigin: origin,
	}
}

func ParseYouTubeID(rawURL string) string {
	parsed, err := url.Parse(strings.TrimSpace(rawURL))
	if err != nil {
		return ""
	}
	scheme := strings.ToLower(parsed.Scheme)
	if scheme != "http" && scheme != "https" {
		return ""
	}
	host := strings.ToLower(parsed.Hostname())
	var id string
	switch host {
	case "youtu.be", "www.youtu.be":
		parts := strings.Split(strings.Trim(parsed.Path, "/"), "/")
		if len(parts) > 0 {
			id = parts[0]
		}
	case "youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com", "youtube-nocookie.com", "www.youtube-nocookie.com":
		parts := strings.Split(strings.Trim(parsed.Path, "/"), "/")
		if len(parts) > 0 && parts[0] == "watch" {
			id = parsed.Query().Get("v")
		} else if len(parts) > 1 && (parts[0] == "shorts" || parts[0] == "embed" || parts[0] == "live") {
			id = parts[1]
		}
	}
	if !youtubeIDPattern.MatchString(id) {
		return ""
	}
	return id
}

func (s *Source) FetchMediaMetadata(ctx context.Context, rawURL string) (domain.MediaMetadata, error) {
	videoID := ParseYouTubeID(rawURL)
	if videoID == "" {
		return domain.MediaMetadata{}, apperr.Wrap(domain.ErrNoteInvalid, errors.New("unsupported media URL"))
	}
	watchURL := "https://www.youtube.com/watch?v=" + url.QueryEscape(videoID)
	endpoint := s.youtubeOrigin + "/oembed?url=" + url.QueryEscape(watchURL) + "&format=json"
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return domain.MediaMetadata{}, err
	}
	resp, err := s.client.Do(req)
	if err != nil {
		return domain.MediaMetadata{Title: "YouTube Video", MediaType: "youtube", YouTubeID: videoID}, nil
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		return domain.MediaMetadata{Title: "YouTube Video", MediaType: "youtube", YouTubeID: videoID}, nil
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, 64*1024))
	if err != nil {
		return domain.MediaMetadata{Title: "YouTube Video", MediaType: "youtube", YouTubeID: videoID}, nil
	}
	var payload struct {
		Title string `json:"title"`
	}
	if err := json.Unmarshal(body, &payload); err != nil || strings.TrimSpace(payload.Title) == "" {
		return domain.MediaMetadata{Title: "YouTube Video", MediaType: "youtube", YouTubeID: videoID}, nil
	}
	return domain.MediaMetadata{
		Title:     strings.TrimSpace(payload.Title),
		MediaType: "youtube",
		YouTubeID: videoID,
	}, nil
}

type captionTrack struct {
	BaseURL      string `json:"baseUrl"`
	LanguageCode string `json:"languageCode"`
	Kind         string `json:"kind"`
}

func (s *Source) FetchYouTubeTranscript(ctx context.Context, videoID, preferredLang string) ([]domain.TranscriptSegment, string, error) {
	videoID = strings.TrimSpace(videoID)
	if !youtubeIDPattern.MatchString(videoID) {
		return nil, "", domain.ErrNoteInvalid
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, s.youtubeOrigin+"/watch?v="+url.QueryEscape(videoID), nil)
	if err != nil {
		return nil, "", err
	}
	req.Header.Set("Accept-Language", "en-US,en;q=0.9")
	resp, err := s.client.Do(req)
	if err != nil {
		return nil, "", err
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		return nil, "", fmt.Errorf("youtube watch returned status %d", resp.StatusCode)
	}
	pageBytes, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err != nil {
		return nil, "", err
	}
	tracks, err := extractCaptionTracks(string(pageBytes))
	if err != nil || len(tracks) == 0 {
		return nil, "", errors.New("no captions available for this YouTube video")
	}

	chosen := tracks[0]
	pref := strings.ToLower(strings.TrimSpace(preferredLang))
	if pref != "" {
		for _, t := range tracks {
			if strings.EqualFold(t.LanguageCode, pref) {
				chosen = t
				break
			}
		}
	} else {
		for _, t := range tracks {
			if strings.HasPrefix(strings.ToLower(t.LanguageCode), "en") && t.Kind != "asr" {
				chosen = t
				break
			}
		}
	}

	trackURL := chosen.BaseURL
	if strings.HasPrefix(trackURL, "/") {
		trackURL = s.youtubeOrigin + trackURL
	}
	if err := validateYouTubeTrackURL(trackURL, s.youtubeOrigin); err != nil {
		return nil, "", err
	}
	if !strings.Contains(trackURL, "fmt=") {
		sep := "?"
		if strings.Contains(trackURL, "?") {
			sep = "&"
		}
		trackURL += sep + "fmt=json3"
	}

	tReq, err := http.NewRequestWithContext(ctx, http.MethodGet, trackURL, nil)
	if err != nil {
		return nil, "", err
	}
	tResp, err := s.client.Do(tReq)
	if err != nil {
		return nil, "", err
	}
	defer func() { _ = tResp.Body.Close() }()
	if tResp.StatusCode != http.StatusOK {
		return nil, "", fmt.Errorf("youtube captions returned status %d", tResp.StatusCode)
	}
	trackBytes, err := io.ReadAll(io.LimitReader(tResp.Body, 4<<20))
	if err != nil {
		return nil, "", err
	}

	if segs, ok := parseJSON3Captions(trackBytes); ok {
		return segs, chosen.LanguageCode, nil
	}
	segs, err := parseXMLCaptions(trackBytes)
	if err != nil {
		return nil, "", err
	}
	return segs, chosen.LanguageCode, nil
}

func extractCaptionTracks(pageHTML string) ([]captionTrack, error) {
	marker := `"captionTracks":`
	idx := strings.Index(pageHTML, marker)
	if idx == -1 {
		return nil, errors.New("captionTracks not found")
	}
	rest := pageHTML[idx+len(marker):]
	start := strings.IndexByte(rest, '[')
	if start == -1 {
		return nil, errors.New("captionTracks array not found")
	}
	depth := 0
	inStr := false
	escaped := false
	end := -1
	for i := start; i < len(rest); i++ {
		c := rest[i]
		if escaped {
			escaped = false
			continue
		}
		if c == '\\' && inStr {
			escaped = true
			continue
		}
		if c == '"' {
			inStr = !inStr
			continue
		}
		if inStr {
			continue
		}
		if c == '[' {
			depth++
		} else if c == ']' {
			depth--
			if depth == 0 {
				end = i + 1
				break
			}
		}
	}
	if end == -1 {
		return nil, errors.New("unterminated captionTracks")
	}
	var tracks []captionTrack
	if err := json.Unmarshal([]byte(rest[start:end]), &tracks); err != nil {
		return nil, err
	}
	return tracks, nil
}

func parseJSON3Captions(raw []byte) ([]domain.TranscriptSegment, bool) {
	var payload struct {
		Events []struct {
			TStartMs    float64 `json:"tStartMs"`
			DDurationMs float64 `json:"dDurationMs"`
			Segs        []struct {
				Utf8 string `json:"utf8"`
			} `json:"segs"`
		} `json:"events"`
	}
	if err := json.Unmarshal(raw, &payload); err != nil || len(payload.Events) == 0 {
		return nil, false
	}
	out := make([]domain.TranscriptSegment, 0, len(payload.Events))
	for _, ev := range payload.Events {
		var sb strings.Builder
		for _, sg := range ev.Segs {
			sb.WriteString(sg.Utf8)
		}
		text := strings.Join(strings.Fields(html.UnescapeString(sb.String())), " ")
		if text == "" {
			continue
		}
		start := ev.TStartMs / 1000.0
		end := start + ev.DDurationMs/1000.0
		out = append(out, domain.TranscriptSegment{
			ID:           fmt.Sprintf("seg-%d", len(out)+1),
			StartSeconds: start,
			EndSeconds:   end,
			Text:         text,
		})
	}
	return out, len(out) > 0
}

func parseXMLCaptions(raw []byte) ([]domain.TranscriptSegment, error) {
	var doc struct {
		Texts []struct {
			Start float64 `xml:"start,attr"`
			Dur   float64 `xml:"dur,attr"`
			Body  string  `xml:",chardata"`
		} `xml:"text"`
	}
	if err := xml.Unmarshal(raw, &doc); err != nil {
		return nil, err
	}
	out := make([]domain.TranscriptSegment, 0, len(doc.Texts))
	for _, t := range doc.Texts {
		text := strings.Join(strings.Fields(html.UnescapeString(t.Body)), " ")
		if text == "" {
			continue
		}
		out = append(out, domain.TranscriptSegment{
			ID:           fmt.Sprintf("seg-%d", len(out)+1),
			StartSeconds: t.Start,
			EndSeconds:   t.Start + t.Dur,
			Text:         text,
		})
	}
	return out, nil
}

const maxWhisperMediaBytes int64 = 25 << 20

func isDisallowedRemoteIP(ip net.IP) bool {
	if ip == nil {
		return true
	}
	return ip.IsLoopback() ||
		ip.IsPrivate() ||
		ip.IsLinkLocalUnicast() ||
		ip.IsLinkLocalMulticast() ||
		ip.IsMulticast() ||
		ip.IsUnspecified()
}

func validateYouTubeTrackURL(rawURL, youtubeOrigin string) error {
	parsed, err := url.Parse(strings.TrimSpace(rawURL))
	if err != nil || parsed.Host == "" {
		return errors.New("invalid youtube caption track URL")
	}
	originParsed, originErr := url.Parse(youtubeOrigin)
	if originErr == nil && originParsed.Host != "" && strings.EqualFold(parsed.Host, originParsed.Host) && strings.EqualFold(parsed.Scheme, originParsed.Scheme) {
		return nil
	}
	if !strings.EqualFold(parsed.Scheme, "https") {
		return errors.New("youtube caption track URL must use https")
	}
	host := strings.ToLower(parsed.Hostname())
	allowed := host == "youtube.com" ||
		strings.HasSuffix(host, ".youtube.com") ||
		host == "googlevideo.com" ||
		strings.HasSuffix(host, ".googlevideo.com")
	if !allowed {
		return errors.New("untrusted youtube caption track host")
	}
	return nil
}

func validateWhisperEndpoint(raw string) (string, bool, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", false, apperr.Wrap(domain.ErrNoteInvalid, errors.New("transcription API URL is required"))
	}
	parsed, err := url.Parse(trimmed)
	if err != nil || parsed.Host == "" {
		return "", false, apperr.Wrap(domain.ErrNoteInvalid, errors.New("invalid transcription API URL"))
	}
	scheme := strings.ToLower(parsed.Scheme)
	host := strings.ToLower(parsed.Hostname())
	isLoopback := host == "localhost" || host == "127.0.0.1" || host == "::1"
	if scheme == "http" && isLoopback {
		return parsed.String(), true, nil
	}
	if scheme != "https" {
		return "", false, apperr.Wrap(domain.ErrNoteInvalid, errors.New("transcription API URL must use https (or localhost http)"))
	}
	if ip := net.ParseIP(host); ip != nil && isDisallowedRemoteIP(ip) {
		return "", false, apperr.Wrap(domain.ErrNoteInvalid, errors.New("private or loopback IP transcription endpoints are not allowed over https"))
	}
	return parsed.String(), false, nil
}

func (s *Source) whisperHTTPClient(allowLoopback bool) *http.Client {
	base := s.client
	if base == nil {
		base = http.DefaultClient
	}
	clone := *base
	clone.CheckRedirect = func(_ *http.Request, _ []*http.Request) error {
		return errors.New("transcription API redirects are not allowed")
	}
	if !allowLoopback {
		var tr *http.Transport
		if existing, ok := base.Transport.(*http.Transport); ok && existing != nil {
			tr = existing.Clone()
		} else if def, ok := http.DefaultTransport.(*http.Transport); ok && def != nil {
			tr = def.Clone()
		} else {
			tr = &http.Transport{}
		}
		dialer := &net.Dialer{}
		tr.DialContext = func(ctx context.Context, network, addr string) (net.Conn, error) {
			host, port, err := net.SplitHostPort(addr)
			if err != nil {
				return nil, err
			}
			ips, err := net.DefaultResolver.LookupIPAddr(ctx, host)
			if err != nil {
				return nil, err
			}
			for _, ipAddr := range ips {
				if isDisallowedRemoteIP(ipAddr.IP) {
					return nil, apperr.Wrap(domain.ErrNoteInvalid, errors.New("transcription endpoint resolved to a disallowed private or loopback IP"))
				}
			}
			if len(ips) == 0 {
				return nil, errors.New("transcription endpoint host did not resolve")
			}
			return dialer.DialContext(ctx, network, net.JoinHostPort(ips[0].IP.String(), port))
		}
		clone.Transport = tr
	}
	return &clone
}

func extensionForMediaMime(mimeType string) string {
	lower := strings.ToLower(strings.TrimSpace(strings.Split(mimeType, ";")[0]))
	switch lower {
	case "audio/mpeg":
		return ".mp3"
	case "audio/mp4":
		return ".m4a"
	case "video/mp4":
		return ".mp4"
	case "audio/webm", "video/webm":
		return ".webm"
	case "audio/wav":
		return ".wav"
	case "audio/ogg", "video/ogg":
		return ".ogg"
	case "audio/flac":
		return ".flac"
	case "audio/aac":
		return ".aac"
	case "video/quicktime":
		return ".mov"
	default:
		return ".bin"
	}
}

func ensureFilenameExtension(filename, mimeType string) string {
	clean := strings.TrimSpace(strings.ReplaceAll(filename, `"`, ""))
	if clean == "" {
		clean = "media"
	}
	if !strings.Contains(clean, ".") {
		clean += extensionForMediaMime(mimeType)
	}
	return clean
}

func (s *Source) TranscribeMedia(ctx context.Context, filename, mimeType string, content io.Reader, opts domain.TranscriptGenerateRequest) ([]domain.TranscriptSegment, string, error) {
	endpoint, allowLoopback, err := validateWhisperEndpoint(opts.APIURL)
	if err != nil {
		return nil, "", err
	}
	model := strings.TrimSpace(opts.Model)
	if model == "" {
		model = "whisper-1"
	}
	filename = ensureFilenameExtension(filename, mimeType)

	var body bytes.Buffer
	writer := multipart.NewWriter(&body)

	h := make(textproto.MIMEHeader)
	h.Set("Content-Disposition", fmt.Sprintf(`form-data; name="file"; filename="%s"`, filename))
	if mimeType != "" {
		h.Set("Content-Type", mimeType)
	}
	part, err := writer.CreatePart(h)
	if err != nil {
		return nil, "", err
	}
	written, err := io.Copy(part, io.LimitReader(content, maxWhisperMediaBytes+1))
	if err != nil {
		return nil, "", err
	}
	if written > maxWhisperMediaBytes {
		return nil, "", apperr.Wrap(domain.ErrAssetTooLarge, errors.New("media file exceeds the 25 MiB transcription API limit"))
	}
	_ = writer.WriteField("model", model)
	_ = writer.WriteField("response_format", "verbose_json")
	if lang := strings.TrimSpace(opts.Language); lang != "" {
		_ = writer.WriteField("language", lang)
	}
	if err := writer.Close(); err != nil {
		return nil, "", err
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, &body)
	if err != nil {
		return nil, "", err
	}
	req.Header.Set("Content-Type", writer.FormDataContentType())
	if key := strings.TrimSpace(opts.APIKey); key != "" {
		req.Header.Set("Authorization", "Bearer "+key)
	}

	resp, err := s.whisperHTTPClient(allowLoopback).Do(req)
	if err != nil {
		return nil, "", err
	}
	defer func() { _ = resp.Body.Close() }()
	respBytes, err := io.ReadAll(io.LimitReader(resp.Body, 8<<20))
	if err != nil {
		return nil, "", err
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, "", fmt.Errorf("transcription API returned status %d", resp.StatusCode)
	}

	var verbose struct {
		Language string `json:"language"`
		Text     string `json:"text"`
		Segments []struct {
			Start float64 `json:"start"`
			End   float64 `json:"end"`
			Text  string  `json:"text"`
		} `json:"segments"`
	}
	if err := json.Unmarshal(respBytes, &verbose); err != nil {
		return nil, "", err
	}
	segs := make([]domain.TranscriptSegment, 0, len(verbose.Segments))
	for _, seg := range verbose.Segments {
		t := strings.TrimSpace(seg.Text)
		if t == "" {
			continue
		}
		segs = append(segs, domain.TranscriptSegment{
			ID:           fmt.Sprintf("seg-%d", len(segs)+1),
			StartSeconds: seg.Start,
			EndSeconds:   seg.End,
			Text:         t,
		})
	}
	if len(segs) == 0 && strings.TrimSpace(verbose.Text) != "" {
		segs = append(segs, domain.TranscriptSegment{
			ID:           "seg-1",
			StartSeconds: 0,
			EndSeconds:   0,
			Text:         strings.TrimSpace(verbose.Text),
		})
	}
	return segs, verbose.Language, nil
}
