<?php

namespace App\Controllers;

use InvalidArgumentException;

class Api extends BaseController
{
    private $db;

    public function initController($request, $response, $logger)
    {
        parent::initController($request, $response, $logger);
        $this->db = \Config\Database::connect();
        date_default_timezone_set('Asia/Karachi');
        $this->applyApiHeaders('GET, POST, PUT, DELETE, OPTIONS');
    }

    public function preflight()
    {
        return $this->response->setStatusCode(204);
    }

    private function out($data, int $code = 200)
    {
        return $this->response->setStatusCode($code)->setJSON($data);
    }

    private function err(string $message, int $code = 400, array $extra = [])
    {
        return $this->out(array_merge(['error' => $message], $extra), $code);
    }

    private function body(): array
    {
        $data = $this->request->getJSON(true);
        return is_array($data) ? $data : [];
    }

    private function text($value, int $max = 255): string
    {
        return mb_substr(trim((string) $value), 0, $max);
    }

    private function eventId(?array $body = null): int
    {
        return (int) (($body['event_id'] ?? null) ?: $this->request->getGet('event_id'));
    }

    private function authUser(array $roles = []): ?array
    {
        $header = $this->request->getHeaderLine('Authorization');
        if (!preg_match('/^Bearer\s+([a-f0-9]{64})$/i', trim($header), $matches)) {
            return null;
        }

        $user = $this->db->table('users')
            ->where('token', $matches[1])
            ->where('token_expires_at >=', date('Y-m-d H:i:s'))
            ->get()->getRowArray();

        if (!$user || ($roles && !in_array($user['role'], $roles, true))) {
            return null;
        }

        return $user;
    }

    private function publicUser(array $user): array
    {
        return [
            'id' => (int) $user['id'],
            'name' => $user['name'],
            'email' => $user['email'],
            'role' => $user['role'],
            'has_password' => !empty($user['password']),
        ];
    }

    private function publicEvent(array $event): array
    {
        return [
            'id' => (int) $event['id'],
            'name' => $event['name'],
            'event_date' => $event['event_date'],
            'venue' => $event['venue'],
            'description' => $event['description'],
            'status' => $event['status'],
        ];
    }

    private function issueToken(int $userId): string
    {
        $token = bin2hex(random_bytes(32));
        $this->db->table('users')->where('id', $userId)->update([
            'token' => $token,
            'token_expires_at' => date('Y-m-d H:i:s', time() + 86400),
        ]);
        return $token;
    }

    private function memberRole(int $eventId, int $userId): ?string
    {
        $row = $this->db->table('event_members')
            ->where(['event_id' => $eventId, 'user_id' => $userId, 'status' => 'active'])
            ->get()->getRowArray();
        return $row['role'] ?? null;
    }

    private function eventForUser(array $user, int $eventId, array $roles = []): ?array
    {
        $event = $this->db->table('events')->where('id', $eventId)->get()->getRowArray();
        if (!$event) {
            return null;
        }

        $role = $this->memberRole($eventId, (int) $user['id']);
        if (!$role && (int) $event['created_by'] === (int) $user['id']) {
            $role = 'organizer';
        }
        if (!$role || ($roles && !in_array($role, $roles, true))) {
            return null;
        }
        return $event;
    }

    private function findDelegate(string $code, ?int $eventId = null): ?array
    {
        $builder = $this->db->table('delegates')->where('pass_code', strtoupper(trim($code)));
        if ($eventId !== null) {
            $builder->where('event_id', $eventId);
        }
        return $builder->get()->getRowArray();
    }

    private function sessionSpeakerId(array $session): ?int
    {
        $speakerId = (int) ($session['speaker_id'] ?? 0);
        if (!$speakerId && array_key_exists('speaker_user_id', $session)) {
            $speakerId = (int) $session['speaker_user_id'];
        }
        return $speakerId ?: null;
    }

    private function passCode(): string
    {
        return 'D' . strtoupper(bin2hex(random_bytes(4)));
    }

    private function temporaryPassword(): string
    {
        $alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789@#';
        $password = '';
        for ($i = 0; $i < 12; $i++) {
            $password .= $alphabet[random_int(0, strlen($alphabet) - 1)];
        }
        return $password;
    }

    private function isDuplicate(\Throwable $e): bool
    {
        return (int) $e->getCode() === 1062 || str_contains(strtolower($e->getMessage()), 'duplicate');
    }

    private function publishRealtime(string $path, array $data): void
    {
        $url = env('FIREBASE_DATABASE_URL');
        $token = env('FIREBASE_AUTH_TOKEN');
        if (!$url || !$token || !function_exists('curl_init')) {
            return;
        }

        $ch = curl_init(rtrim($url, '/') . '/' . ltrim($path, '/') . '.json?auth=' . rawurlencode($token));
        curl_setopt_array($ch, [
            CURLOPT_CUSTOMREQUEST => 'PUT',
            CURLOPT_POSTFIELDS => json_encode($data, JSON_UNESCAPED_UNICODE),
            CURLOPT_HTTPHEADER => ['Content-Type: application/json'],
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_TIMEOUT => 3,
            CURLOPT_CONNECTTIMEOUT => 2,
        ]);
        curl_exec($ch);
        curl_close($ch);
    }

    private function attendanceSnapshot(int $eventId): array
    {
        $rows = $this->db->table('sessions s')
            ->select('s.id, COUNT(c.id) AS checkin_count')
            ->join('checkins c', 'c.session_id = s.id', 'left')
            ->where('s.event_id', $eventId)
            ->groupBy('s.id')
            ->get()->getResultArray();
        $result = [];
        foreach ($rows as $row) {
            $result[(string) $row['id']] = (int) $row['checkin_count'];
        }
        return $result;
    }

    private function pollResults(array $poll): array
    {
        $options = json_decode($poll['options'], true);
        $options = is_array($options) ? array_values($options) : [];
        $rows = $this->db->table('poll_votes')
            ->select('selected_option, COUNT(*) AS vote_count')
            ->where('poll_id', $poll['id'])
            ->groupBy('selected_option')
            ->get()->getResultArray();
        $votes = [];
        $distribution = [];
        foreach ($options as $option) {
            $votes[$option] = 0;
            $distribution[] = ['option' => $option, 'count' => 0];
        }
        foreach ($rows as $row) {
            $option = $row['selected_option'];
            if (!array_key_exists($option, $votes)) {
                continue;
            }
            $count = (int) $row['vote_count'];
            $votes[$option] = $count;
            foreach ($distribution as &$item) {
                if ($item['option'] === $option) {
                    $item['count'] = $count;
                    break;
                }
            }
            unset($item);
        }

        return [
            'id' => (int) $poll['id'],
            'event_id' => (int) $poll['event_id'],
            'question' => $poll['question'],
            'options' => $options,
            'votes' => $votes,
            'distribution' => $distribution,
            'total_votes' => array_sum($votes),
            'is_active' => (bool) $poll['is_active'],
        ];
    }

    public function login()
    {
        $in = $this->body();
        $email = strtolower($this->text($in['email'] ?? '', 120));
        $password = is_string($in['password'] ?? null) ? $in['password'] : '';
        if (!$email || !$password) {
            return $this->err('Email and password are required.', 422);
        }

        $user = $this->db->table('users')->where('email', $email)->get()->getRowArray();
        if ($user && $user['locked_until'] && strtotime($user['locked_until']) > time()) {
            return $this->err('Too many failed attempts. Try again in 15 minutes.', 429);
        }

        if (!$user || empty($user['password']) || !password_verify($password, $user['password'])) {
            if ($user) {
                $attempts = (int) $user['failed_attempts'] + 1;
                $this->db->table('users')->where('id', $user['id'])->update([
                    'failed_attempts' => $attempts,
                    'locked_until' => $attempts >= 5 ? date('Y-m-d H:i:s', time() + 900) : null,
                ]);
            }
            return $this->err('Invalid email or password.', 401);
        }

        $this->db->table('users')->where('id', $user['id'])->update([
            'failed_attempts' => 0,
            'locked_until' => null,
        ]);
        $token = $this->issueToken((int) $user['id']);
        return $this->out([
            'token' => $token,
            'user' => $this->publicUser($user),
            'name' => $user['name'],
            'role' => $user['role'],
        ]);
    }

    public function logout()
    {
        $user = $this->authUser();
        if ($user) {
            $this->db->table('users')->where('id', $user['id'])->update([
                'token' => null,
                'token_expires_at' => null,
            ]);
        }
        return $this->out(['ok' => true]);
    }

    public function changePassword()
    {
        $user = $this->authUser();
        if (!$user) {
            return $this->err('Unauthorized.', 401);
        }
        $in = $this->body();
        $current = is_string($in['current_password'] ?? null) ? $in['current_password'] : '';
        $next = is_string($in['new_password'] ?? null) ? $in['new_password'] : '';
        if (!empty($user['password']) && !password_verify($current, $user['password'])) {
            return $this->err('Current password is incorrect.', 422);
        }
        if (strlen($next) < 8) {
            return $this->err('New password must be at least 8 characters.', 422);
        }
        $this->db->table('users')->where('id', $user['id'])->update([
            'password' => password_hash($next, PASSWORD_DEFAULT),
        ]);
        return $this->out(['ok' => true, 'token' => $this->issueToken((int) $user['id'])]);
    }

    public function me()
    {
        $user = $this->authUser();
        if (!$user) {
            return $this->err('Unauthorized.', 401);
        }
        return $this->out($this->publicUser($user));
    }

    public function publicEvents()
    {
        $events = $this->db->table('events')
            ->select('id, name, event_date, venue, status')
            ->where('status', 'active')
            ->orderBy('event_date', 'ASC')
            ->get()->getResultArray();
        foreach ($events as &$event) {
            $event['id'] = (int) $event['id'];
        }
        return $this->out($events);
    }

    public function register()
    {
        $in = $this->body();
        $name = $this->text($in['name'] ?? '', 100);
        $email = strtolower($this->text($in['email'] ?? '', 120));
        $password = is_string($in['password'] ?? null) ? $in['password'] : '';
        $eventId = $this->eventId($in);
        if (!$name || !filter_var($email, FILTER_VALIDATE_EMAIL) || strlen($password) < 8 || !$eventId) {
            return $this->err('Name, valid email, password (8+ characters) and event are required.', 422);
        }
        $event = $this->db->table('events')->where('id', $eventId)->get()->getRowArray();
        if (!$event || $event['status'] !== 'active') {
            return $this->err('Registration is not open for this event.', 404);
        }
        if ($this->db->table('users')->where('email', $email)->countAllResults()) {
            return $this->err('An account with this email already exists. Please sign in.', 409);
        }

        $code = $this->passCode();
        $this->db->transBegin();
        try {
            $this->db->table('users')->insert([
                'name' => $name,
                'email' => $email,
                'password' => password_hash($password, PASSWORD_DEFAULT),
                'role' => 'delegate',
            ]);
            $userId = (int) $this->db->insertID();
            $this->db->table('delegates')->insert([
                'event_id' => $eventId,
                'user_id' => $userId,
                'pass_code' => $code,
                'name' => $name,
                'email' => $email,
                'company' => $this->text($in['company'] ?? '', 120),
                'phone' => $this->text($in['phone'] ?? '', 30),
                'designation' => $this->text($in['designation'] ?? '', 100),
            ]);
            $this->db->table('event_members')->insert([
                'event_id' => $eventId,
                'user_id' => $userId,
                'role' => 'delegate',
            ]);
            if (!$this->db->transStatus()) {
                throw new \RuntimeException('Registration transaction failed.');
            }
            $this->db->transCommit();
        } catch (\Throwable $e) {
            $this->db->transRollback();
            if ($this->isDuplicate($e)) {
                return $this->err('This email or pass code is already registered.', 409);
            }
            throw $e;
        }

        $user = $this->db->table('users')->where('id', $userId)->get()->getRowArray();
        return $this->out([
            'token' => $this->issueToken($userId),
            'user' => $this->publicUser($user),
            'pass_code' => $code,
            'event' => $this->publicEvent($event),
        ], 201);
    }

    public function events()
    {
        $user = $this->authUser();
        if (!$user) {
            return $this->err('Unauthorized.', 401);
        }
        $events = $this->db->table('events e')
            ->select('e.*')
            ->join('event_members em', 'em.event_id = e.id')
            ->where('em.user_id', $user['id'])
            ->where('em.status', 'active')
            ->groupBy('e.id')
            ->orderBy('e.event_date', 'ASC')
            ->get()->getResultArray();
        foreach ($events as &$event) {
            $event['id'] = (int) $event['id'];
            $event['total_revenue'] = (float) $event['total_revenue'];
            $event['total_cost'] = (float) $event['total_cost'];
            if ($user['role'] !== 'organizer') {
                unset($event['total_revenue'], $event['total_cost']);
            }
        }
        return $this->out($events);
    }

    public function addEvent()
    {
        $user = $this->authUser(['organizer']);
        if (!$user) {
            return $this->err('Organizer access required.', 403);
        }
        $in = $this->body();
        $name = $this->text($in['name'] ?? '', 150);
        $date = $this->text($in['event_date'] ?? '', 10);
        $status = $this->text($in['status'] ?? 'active', 20);
        if (!$name || !preg_match('/^\d{4}-\d{2}-\d{2}$/', $date) || !in_array($status, ['draft', 'active', 'completed'], true)) {
            return $this->err('Event name, valid date and status are required.', 422);
        }
        $revenue = max(0, (float) ($in['total_revenue'] ?? 0));
        $cost = max(0, (float) ($in['total_cost'] ?? 0));

        $this->db->transBegin();
        try {
            $this->db->table('events')->insert([
                'name' => $name,
                'event_date' => $date,
                'venue' => $this->text($in['venue'] ?? '', 150),
                'description' => $this->text($in['description'] ?? '', 2000),
                'status' => $status,
                'total_revenue' => $revenue,
                'total_cost' => $cost,
                'created_by' => $user['id'],
            ]);
            $eventId = (int) $this->db->insertID();
            $this->db->table('event_members')->insert([
                'event_id' => $eventId,
                'user_id' => $user['id'],
                'role' => 'organizer',
            ]);
            if (!$this->db->transStatus()) {
                throw new \RuntimeException('Event transaction failed.');
            }
            $this->db->transCommit();
        } catch (\Throwable $e) {
            $this->db->transRollback();
            throw $e;
        }
        return $this->out(['ok' => true, 'id' => $eventId], 201);
    }

    public function updateEvent($id)
    {
        $user = $this->authUser(['organizer']);
        if (!$user) {
            return $this->err('Organizer access required.', 403);
        }
        if (!$this->eventForUser($user, (int) $id, ['organizer'])) {
            return $this->err('Event workspace not found or access denied.', 404);
        }
        $in = $this->body();
        $update = [];
        if (isset($in['name'])) {
            $update['name'] = $this->text($in['name'], 150);
        }
        if (isset($in['event_date'])) {
            $date = $this->text($in['event_date'], 10);
            if (!preg_match('/^\d{4}-\d{2}-\d{2}$/', $date)) {
                return $this->err('Invalid event date.', 422);
            }
            $update['event_date'] = $date;
        }
        if (isset($in['venue'])) {
            $update['venue'] = $this->text($in['venue'], 150);
        }
        if (isset($in['description'])) {
            $update['description'] = $this->text($in['description'], 2000);
        }
        if (isset($in['status'])) {
            $status = $this->text($in['status'], 20);
            if (!in_array($status, ['draft', 'active', 'completed'], true)) {
                return $this->err('Invalid event status.', 422);
            }
            $update['status'] = $status;
        }
        if (isset($in['total_revenue'])) {
            $update['total_revenue'] = max(0, (float) $in['total_revenue']);
        }
        if (isset($in['total_cost'])) {
            $update['total_cost'] = max(0, (float) $in['total_cost']);
        }
        if (isset($update['name']) && $update['name'] === '') {
            return $this->err('Event name cannot be empty.', 422);
        }
        if ($update) {
            $this->db->table('events')->where('id', (int) $id)->update($update);
        }
        return $this->out(['ok' => true]);
    }

    public function deleteEvent($id)
    {
        $user = $this->authUser(['organizer']);
        if (!$user) {
            return $this->err('Organizer access required.', 403);
        }
        if (!$this->eventForUser($user, (int) $id, ['organizer'])) {
            return $this->err('Event workspace not found or access denied.', 404);
        }
        $this->db->table('events')->where('id', (int) $id)->delete();
        return $this->out(['ok' => true]);
    }

    public function eventMembers($id)
    {
        $user = $this->authUser(['organizer']);
        if (!$user) {
            return $this->err('Organizer access required.', 403);
        }
        if (!$this->eventForUser($user, (int) $id, ['organizer'])) {
            return $this->err('Event workspace not found or access denied.', 404);
        }
        $rows = $this->db->table('event_members em')
            ->select('em.user_id, em.role, em.status, u.name, u.email, COALESCE(d.company, "") AS company')
            ->join('users u', 'u.id = em.user_id')
            ->join('delegates d', 'd.user_id = u.id AND d.event_id = em.event_id', 'left')
            ->where('em.event_id', (int) $id)
            ->orderBy('u.name', 'ASC')
            ->get()->getResultArray();
        foreach ($rows as &$row) {
            $row['user_id'] = (int) $row['user_id'];
        }
        return $this->out($rows);
    }

    public function addEventMember($id)
    {
        $user = $this->authUser(['organizer']);
        if (!$user) {
            return $this->err('Organizer access required.', 403);
        }
        $eventId = (int) $id;
        if (!$this->eventForUser($user, $eventId, ['organizer'])) {
            return $this->err('Event workspace not found or access denied.', 404);
        }
        $in = $this->body();
        $email = strtolower($this->text($in['email'] ?? '', 120));
        $role = $this->text($in['role'] ?? '', 20);
        if (!filter_var($email, FILTER_VALIDATE_EMAIL) || !in_array($role, ['sponsor', 'speaker', 'delegate'], true)) {
            return $this->err('Valid email and sponsor, speaker or delegate role are required.', 422);
        }

        $this->db->transBegin();
        try {
            $member = $this->db->table('users')->where('email', $email)->get()->getRowArray();
            $temporaryPassword = null;
            if (!$member) {
                $temporaryPassword = $this->temporaryPassword();
                $this->db->table('users')->insert([
                    'name' => $this->text($in['name'] ?? explode('@', $email)[0], 100),
                    'email' => $email,
                    'password' => password_hash($temporaryPassword, PASSWORD_DEFAULT),
                    'role' => $role,
                ]);
                $memberId = (int) $this->db->insertID();
                $member = ['name' => $this->text($in['name'] ?? explode('@', $email)[0], 100)];
            } else {
                if ($member['role'] !== $role) {
                    $this->db->transRollback();
                    return $this->err('This account has a different role.', 409);
                }
                $memberId = (int) $member['id'];
            }

            $membership = $this->db->table('event_members')
                ->where(['event_id' => $eventId, 'user_id' => $memberId])
                ->get()->getRowArray();
            if ($membership) {
                $this->db->table('event_members')->where('id', $membership['id'])->update([
                    'role' => $role,
                    'status' => 'active',
                ]);
            } else {
                $this->db->table('event_members')->insert([
                    'event_id' => $eventId,
                    'user_id' => $memberId,
                    'role' => $role,
                ]);
            }

            if ($role === 'delegate' && !$this->db->table('delegates')->where(['event_id' => $eventId, 'user_id' => $memberId])->countAllResults()) {
                $this->db->table('delegates')->insert([
                    'event_id' => $eventId,
                    'user_id' => $memberId,
                    'pass_code' => $this->passCode(),
                    'name' => $member['name'],
                    'email' => $email,
                ]);
            }
            if (!$this->db->transStatus()) {
                throw new \RuntimeException('Member transaction failed.');
            }
            $this->db->transCommit();
        } catch (\Throwable $e) {
            $this->db->transRollback();
            if ($this->isDuplicate($e)) {
                return $this->err('Member or delegate already exists.', 409);
            }
            throw $e;
        }
        return $this->out([
            'ok' => true,
            'temporary_password' => $temporaryPassword,
        ], 201);
    }

    private function sessionPayload(array $in, int $eventId): array
    {
        $title = $this->text($in['title'] ?? '', 150);
        $start = $this->text($in['start_time'] ?? '', 8);
        $end = $this->text($in['end_time'] ?? '', 8);
        $normalize = static function (string $time): string {
            if (preg_match('/^([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/', $time)) {
                return strlen($time) === 5 ? $time . ':00' : $time;
            }
            return '';
        };
        $start = $normalize($start);
        $end = $normalize($end);
        if (!$title || !$start || !$end || $end <= $start) {
            throw new InvalidArgumentException('Title, valid start time and a later end time are required.');
        }
        $capacity = (int) ($in['capacity'] ?? 100);
        if ($capacity < 1 || $capacity > 100000) {
            throw new InvalidArgumentException('Capacity must be between 1 and 100000.');
        }
        $speakerId = (int) ($in['speaker_id'] ?? 0) ?: null;
        $speakerName = $this->text($in['speaker_name'] ?? '', 120);
        if ($speakerId) {
            $speaker = $this->db->table('users')->where('id', $speakerId)->get()->getRowArray();
            if (!$speaker || $speaker['role'] !== 'speaker' || !$this->memberRole($eventId, $speakerId)) {
                throw new InvalidArgumentException('Selected speaker is not a member of this event.');
            }
            $speakerName = $speakerName ?: $speaker['name'];
        }
        return [
            'event_id' => $eventId,
            'title' => $title,
            'start_time' => $start,
            'end_time' => $end,
            'capacity' => $capacity,
            'speaker_id' => $speakerId,
            'speaker_name' => $speakerName,
            'room' => $this->text($in['room'] ?? '', 80),
            'track' => $this->text($in['track'] ?? '', 80),
            'description' => $this->text($in['description'] ?? '', 5000),
        ];
    }

    public function sessions()
    {
        $user = $this->authUser();
        if (!$user) {
            return $this->err('Unauthorized.', 401);
        }
        $eventId = $this->eventId();
        if (!$this->eventForUser($user, $eventId)) {
            return $this->err('Event workspace not found or access denied.', 404);
        }
        $rows = $this->db->table('sessions')->where('event_id', $eventId)->orderBy('start_time')->get()->getResultArray();
        foreach ($rows as &$row) {
            $row['id'] = (int) $row['id'];
            $row['event_id'] = $eventId;
            $row['capacity'] = (int) $row['capacity'];
            $row['speaker_id'] = $this->sessionSpeakerId($row);
            $row['checkin_count'] = (int) $this->db->table('checkins')->where('session_id', $row['id'])->countAllResults();
            $row['can_checkin'] = $user['role'] === 'organizer' || ($user['role'] === 'speaker' && $row['speaker_id'] === (int) $user['id']);
        }
        return $this->out($rows);
    }

    public function sessionDetails($id)
    {
        $user = $this->authUser();
        if (!$user) {
            return $this->err('Unauthorized.', 401);
        }
        $session = $this->db->table('sessions')->where('id', (int) $id)->get()->getRowArray();
        if (!$session) {
            return $this->err('Session not found.', 404);
        }
        $event = $this->eventForUser($user, (int) $session['event_id']);
        if (!$event) {
            return $this->err('Session not found or access denied.', 404);
        }

        $session['id'] = (int) $session['id'];
        $session['event_id'] = (int) $session['event_id'];
        $session['capacity'] = (int) $session['capacity'];
        $session['speaker_id'] = $this->sessionSpeakerId($session);
        $session['description'] = (string) ($session['description'] ?? '');
        $session['date'] = !empty($session['session_date']) ? $session['session_date'] : $event['event_date'];
        $session['can_checkin'] = $user['role'] === 'organizer'
            || ($user['role'] === 'speaker' && $session['speaker_id'] === (int) $user['id']);

        $speaker = null;
        if ($session['speaker_id']) {
            $speakerRow = $this->db->table('users')->where('id', $session['speaker_id'])->get()->getRowArray();
            if ($speakerRow) {
                $speaker = ['id' => (int) $speakerRow['id'], 'account_assigned' => true];
                foreach (['name', 'email', 'designation', 'company', 'bio', 'website'] as $field) {
                    $speaker[$field] = (string) ($speakerRow[$field] ?? '');
                }
            }
        }
        $speakerName = trim((string) ($session['speaker_name'] ?? ''));
        if (!$speaker && $speakerName !== '') {
            $speaker = [
                'id' => null,
                'account_assigned' => false,
                'name' => $speakerName,
                'email' => '',
                'designation' => '',
                'company' => '',
                'bio' => '',
                'website' => '',
            ];
        }

        $registered = (int) $this->db->table('delegates')->where('event_id', $session['event_id'])->countAllResults();
        $checkins = (int) $this->db->table('checkins')->where('session_id', $session['id'])->countAllResults();
        $attendance = [
            'registered_attendees' => $registered,
            'actual_checkins' => $checkins,
            'attendance_rate' => $registered > 0 ? round(($checkins / $registered) * 100, 1) : 0,
            'remaining_capacity' => max(0, $session['capacity'] - $checkins),
        ];

        return $this->out([
            'session' => $session,
            'event' => $this->publicEvent($event),
            'speaker' => $speaker,
            'attendance' => $attendance,
        ]);
    }

    public function addSession()
    {
        $user = $this->authUser(['organizer']);
        if (!$user) {
            return $this->err('Organizer access required.', 403);
        }
        $in = $this->body();
        $eventId = $this->eventId($in);
        if (!$this->eventForUser($user, $eventId, ['organizer'])) {
            return $this->err('Event workspace not found or access denied.', 404);
        }
        try {
            $data = $this->sessionPayload($in, $eventId);
        } catch (InvalidArgumentException $e) {
            return $this->err($e->getMessage(), 422);
        }
        $this->db->table('sessions')->insert($data);
        return $this->out(['ok' => true, 'id' => (int) $this->db->insertID()], 201);
    }

    public function updateSession($id)
    {
        $user = $this->authUser(['organizer']);
        if (!$user) {
            return $this->err('Organizer access required.', 403);
        }
        $session = $this->db->table('sessions')->where('id', (int) $id)->get()->getRowArray();
        if (!$session || !$this->eventForUser($user, (int) $session['event_id'], ['organizer'])) {
            return $this->err('Session not found or access denied.', 404);
        }
        $in = $this->body();
        try {
            $data = $this->sessionPayload($in, (int) $session['event_id']);
        } catch (InvalidArgumentException $e) {
            return $this->err($e->getMessage(), 422);
        }
        $this->db->table('sessions')->where('id', (int) $id)->update($data);
        return $this->out(['ok' => true]);
    }

    public function deleteSession($id)
    {
        $user = $this->authUser(['organizer']);
        if (!$user) {
            return $this->err('Organizer access required.', 403);
        }
        $session = $this->db->table('sessions')->where('id', (int) $id)->get()->getRowArray();
        if (!$session || !$this->eventForUser($user, (int) $session['event_id'], ['organizer'])) {
            return $this->err('Session not found or access denied.', 404);
        }
        $this->db->table('sessions')->where('id', (int) $id)->delete();
        return $this->out(['ok' => true]);
    }

    public function sessionCheckins($id)
    {
        $user = $this->authUser(['organizer', 'speaker']);
        if (!$user) {
            return $this->err('Organizer or speaker access required.', 403);
        }
        $session = $this->db->table('sessions')->where('id', (int) $id)->get()->getRowArray();
        if (!$session || !$this->eventForUser($user, (int) $session['event_id'])) {
            return $this->err('Session not found or access denied.', 404);
        }
        if ($user['role'] === 'speaker' && $this->sessionSpeakerId($session) !== (int) $user['id']) {
            return $this->err('You can only view attendance for your assigned sessions.', 403);
        }
        $rows = $this->db->table('checkins c')
            ->select('d.name, d.email, d.company, d.phone, d.pass_code, c.checked_at')
            ->join('delegates d', 'd.id = c.delegate_id')
            ->where('c.session_id', (int) $id)
            ->orderBy('c.checked_at', 'DESC')
            ->get()->getResultArray();
        return $this->out(['session' => $session, 'checkins' => $rows]);
    }

    public function delegates()
    {
        $user = $this->authUser(['organizer']);
        if (!$user) {
            return $this->err('Organizer access required.', 403);
        }
        $eventId = $this->eventId();
        if (!$this->eventForUser($user, $eventId, ['organizer'])) {
            return $this->err('Event workspace not found or access denied.', 404);
        }
        $rows = $this->db->table('delegates')->where('event_id', $eventId)->orderBy('id', 'DESC')->get()->getResultArray();
        foreach ($rows as &$row) {
            $row['id'] = (int) $row['id'];
            $row['user_id'] = $row['user_id'] ? (int) $row['user_id'] : null;
        }
        return $this->out($rows);
    }

    public function addDelegate()
    {
        $user = $this->authUser(['organizer']);
        if (!$user) {
            return $this->err('Organizer access required. Delegates can use public registration.', 403);
        }
        $in = $this->body();
        $eventId = $this->eventId($in);
        if (!$this->eventForUser($user, $eventId, ['organizer'])) {
            return $this->err('Event workspace not found or access denied.', 404);
        }
        $name = $this->text($in['name'] ?? '', 100);
        $email = strtolower($this->text($in['email'] ?? '', 120));
        if (!$name || !filter_var($email, FILTER_VALIDATE_EMAIL)) {
            return $this->err('Name and valid email are required.', 422);
        }
        if ($this->db->table('delegates')->where(['event_id' => $eventId, 'email' => $email])->countAllResults()) {
            return $this->err('This email is already registered for the event.', 409);
        }

        $this->db->transBegin();
        try {
            $account = $this->db->table('users')->where('email', $email)->get()->getRowArray();
            $temporaryPassword = null;
            if (!$account) {
                $temporaryPassword = $this->temporaryPassword();
                $this->db->table('users')->insert([
                    'name' => $name,
                    'email' => $email,
                    'password' => password_hash($temporaryPassword, PASSWORD_DEFAULT),
                    'role' => 'delegate',
                ]);
                $userId = (int) $this->db->insertID();
            } else {
                if ($account['role'] !== 'delegate') {
                    $this->db->transRollback();
                    return $this->err('This email belongs to a non-delegate account.', 409);
                }
                $userId = (int) $account['id'];
            }
            $code = $this->passCode();
            $this->db->table('delegates')->insert([
                'event_id' => $eventId,
                'user_id' => $userId,
                'pass_code' => $code,
                'name' => $name,
                'email' => $email,
                'company' => $this->text($in['company'] ?? '', 120),
                'phone' => $this->text($in['phone'] ?? '', 30),
                'designation' => $this->text($in['designation'] ?? '', 100),
            ]);
            $membership = $this->db->table('event_members')->where(['event_id' => $eventId, 'user_id' => $userId])->get()->getRowArray();
            if ($membership) {
                $this->db->table('event_members')->where('id', $membership['id'])->update(['role' => 'delegate', 'status' => 'active']);
            } else {
                $this->db->table('event_members')->insert(['event_id' => $eventId, 'user_id' => $userId, 'role' => 'delegate']);
            }
            if (!$this->db->transStatus()) {
                throw new \RuntimeException('Delegate transaction failed.');
            }
            $this->db->transCommit();
        } catch (\Throwable $e) {
            $this->db->transRollback();
            if ($this->isDuplicate($e)) {
                return $this->err('This email or pass code is already registered.', 409);
            }
            throw $e;
        }

        $event = $this->db->table('events')->where('id', $eventId)->get()->getRowArray();
        return $this->out([
            'pass_code' => $code,
            'name' => $name,
            'email' => $email,
            'company' => $this->text($in['company'] ?? '', 120),
            'phone' => $this->text($in['phone'] ?? '', 30),
            'designation' => $this->text($in['designation'] ?? '', 100),
            'temporary_password' => $temporaryPassword,
            'event' => $event,
        ], 201);
    }

    public function checkin()
    {
        $user = $this->authUser(['organizer', 'speaker']);
        if (!$user) {
            return $this->err('Organizer or speaker access required.', 403);
        }
        $in = $this->body();
        $sessionId = (int) ($in['session_id'] ?? 0);
        $session = $this->db->table('sessions')->where('id', $sessionId)->get()->getRowArray();
        if (!$session) {
            return $this->err('Session not found.', 404);
        }
        $eventId = (int) $session['event_id'];
        if (!$this->eventForUser($user, $eventId)) {
            return $this->err('Event workspace not found or access denied.', 404);
        }
        if ($user['role'] === 'speaker' && $this->sessionSpeakerId($session) !== (int) $user['id']) {
            return $this->err('You can only check in delegates for your assigned sessions.', 403);
        }
        $delegate = $this->findDelegate($this->text($in['pass_code'] ?? '', 20), $eventId);
        if (!$delegate) {
            return $this->err('Invalid pass for this event.', 404);
        }

        $this->db->transBegin();
        try {
            $locked = $this->db->query('SELECT * FROM sessions WHERE id = ? FOR UPDATE', [$sessionId])->getRowArray();
            $existing = $this->db->table('checkins')->where(['delegate_id' => $delegate['id'], 'session_id' => $sessionId])->get()->getRowArray();
            if ($existing) {
                $this->db->transRollback();
                return $this->err($delegate['name'] . ' is already checked in to this session.', 409, [
                    'already_checked_in' => true,
                    'name' => $delegate['name'],
                    'session' => $session['title'],
                    'checked_at' => $existing['checked_at'],
                ]);
            }
            $count = (int) $this->db->table('checkins')->where('session_id', $sessionId)->countAllResults();
            if ($count >= (int) $locked['capacity']) {
                $this->db->transRollback();
                return $this->err('Session is full. Capacity: ' . $locked['capacity'], 409);
            }
            $now = date('Y-m-d H:i:s');
            $this->db->table('checkins')->insert([
                'event_id' => $eventId,
                'delegate_id' => $delegate['id'],
                'session_id' => $sessionId,
                'checked_at' => $now,
            ]);
            $checkinId = (int) $this->db->insertID();
            if (!$this->db->transStatus()) {
                throw new \RuntimeException('Check-in transaction failed.');
            }
            $this->db->transCommit();
        } catch (\Throwable $e) {
            $this->db->transRollback();
            if ($this->isDuplicate($e)) {
                return $this->err('This delegate is already checked in.', 409, ['already_checked_in' => true]);
            }
            throw $e;
        }

        $this->publishRealtime('events/' . $eventId . '/attendance', $this->attendanceSnapshot($eventId));
        $this->publishRealtime('events/' . $eventId . '/flow/' . $checkinId, [
            'id' => $checkinId,
            'session_id' => $sessionId,
            'delegate_id' => (int) $delegate['id'],
            'name' => $delegate['name'],
            'session' => $session['title'],
            'time' => strtotime($now) * 1000,
            'checked_at' => $now,
        ]);
        return $this->out([
            'ok' => true,
            'name' => $delegate['name'],
            'company' => $delegate['company'],
            'session' => $session['title'],
            'session_id' => $sessionId,
            'event_id' => $eventId,
            'checked_at' => $now,
        ]);
    }

    public function lead()
    {
        $user = $this->authUser(['sponsor']);
        if (!$user) {
            return $this->err('Sponsor access required.', 403);
        }
        $in = $this->body();
        $eventId = $this->eventId($in);
        if (!$this->eventForUser($user, $eventId, ['sponsor'])) {
            return $this->err('Event workspace not found or access denied.', 404);
        }
        $delegate = $this->findDelegate($this->text($in['pass_code'] ?? '', 20), $eventId);
        if (!$delegate) {
            return $this->err('Pass code not found for this event.', 404);
        }
        if ($this->db->table('leads')->where([
            'event_id' => $eventId,
            'delegate_id' => $delegate['id'],
            'sponsor_id' => $user['id'],
        ])->countAllResults()) {
            return $this->err('This delegate is already in your captured leads.', 409);
        }

        $this->db->transBegin();
        try {
            $this->db->table('leads')->insert([
                'event_id' => $eventId,
                'delegate_id' => $delegate['id'],
                'sponsor_id' => $user['id'],
                'notes' => $this->text($in['notes'] ?? '', 2000),
                'captured_at' => date('Y-m-d H:i:s'),
            ]);
            if (!$this->db->transStatus()) {
                throw new \RuntimeException('Lead transaction failed.');
            }
            $this->db->transCommit();
        } catch (\Throwable $e) {
            $dbError = $this->db->error();
            $this->db->transRollback();
            if ($this->isDuplicate($e) || (int) ($dbError['code'] ?? 0) === 1062) {
                return $this->err('This delegate is already in your captured leads.', 409);
            }
            throw $e;
        }

        $count = (int) $this->db->table('leads')->where(['event_id' => $eventId, 'sponsor_id' => $user['id']])->countAllResults();
        $this->publishRealtime('events/' . $eventId . '/leads/' . $user['id'], ['count' => $count]);
        return $this->out([
            'ok' => true,
            'name' => $delegate['name'],
            'email' => $delegate['email'],
            'company' => $delegate['company'],
            'phone' => $delegate['phone'],
        ]);
    }

    public function listLeads()
    {
        $user = $this->authUser(['sponsor', 'organizer']);
        if (!$user) {
            return $this->err('Sponsor or organizer access required.', 403);
        }
        $eventId = $this->eventId();
        if (!$this->eventForUser($user, $eventId)) {
            return $this->err('Event workspace not found or access denied.', 404);
        }
        $builder = $this->db->table('leads l')
            ->select('l.id, l.event_id, d.name, d.email, d.company, d.phone, d.designation, d.pass_code, l.notes, l.captured_at, u.name AS sponsor_name')
            ->join('delegates d', 'd.id = l.delegate_id')
            ->join('users u', 'u.id = l.sponsor_id')
            ->where('l.event_id', $eventId);
        if ($user['role'] === 'sponsor') {
            $builder->where('l.sponsor_id', $user['id']);
        }
        $rows = $builder->orderBy('l.captured_at', 'DESC')->get()->getResultArray();
        foreach ($rows as &$row) {
            $row['id'] = (int) $row['id'];
        }
        return $this->out($rows);
    }

    public function polls()
    {
        $user = $this->authUser();
        if (!$user) {
            return $this->err('Unauthorized.', 401);
        }
        $eventId = $this->eventId();
        if (!$this->eventForUser($user, $eventId)) {
            return $this->err('Event workspace not found or access denied.', 404);
        }
        $polls = $this->db->table('polls')->where('event_id', $eventId)->orderBy('is_active', 'DESC')->orderBy('id', 'DESC')->get()->getResultArray();
        $result = [];
        foreach ($polls as $poll) {
            $item = $this->pollResults($poll);
            $vote = $this->db->table('poll_votes')->where(['poll_id' => $poll['id'], 'user_id' => $user['id']])->get()->getRowArray();
            $item['my_vote'] = $vote['selected_option'] ?? null;
            $item['can_manage'] = $user['role'] === 'organizer';
            $result[] = $item;
        }
        return $this->out($result);
    }

    public function addPoll()
    {
        $user = $this->authUser(['organizer']);
        if (!$user) {
            return $this->err('Organizer access required.', 403);
        }
        $in = $this->body();
        $eventId = $this->eventId($in);
        if (!$this->eventForUser($user, $eventId, ['organizer'])) {
            return $this->err('Event workspace not found or access denied.', 404);
        }
        $question = $this->text($in['question'] ?? '', 255);
        $options = is_array($in['options'] ?? null) ? array_values($in['options']) : [];
        $options = array_values(array_unique(array_map(fn ($option) => $this->text($option, 150), $options)));
        if (!$question || count($options) < 2 || count($options) > 6 || in_array('', $options, true)) {
            return $this->err('Question and 2 to 6 non-empty unique options are required.', 422);
        }

        $this->db->transBegin();
        try {
            $this->db->table('polls')->where('event_id', $eventId)->update(['is_active' => 0]);
            $this->db->table('polls')->insert([
                'event_id' => $eventId,
                'question' => $question,
                'options' => json_encode($options, JSON_UNESCAPED_UNICODE),
                'is_active' => 1,
                'created_by' => $user['id'],
            ]);
            $pollId = (int) $this->db->insertID();
            if (!$this->db->transStatus()) {
                throw new \RuntimeException('Poll transaction failed.');
            }
            $this->db->transCommit();
        } catch (\Throwable $e) {
            $this->db->transRollback();
            throw $e;
        }
        $poll = $this->db->table('polls')->where('id', $pollId)->get()->getRowArray();
        $this->publishRealtime('events/' . $eventId . '/polls/' . $pollId, $this->pollResults($poll));
        return $this->out(['ok' => true, 'id' => $pollId], 201);
    }

    public function updatePoll($id)
    {
        $user = $this->authUser(['organizer']);
        if (!$user) {
            return $this->err('Organizer access required.', 403);
        }
        $poll = $this->db->table('polls')->where('id', (int) $id)->get()->getRowArray();
        if (!$poll || !$this->eventForUser($user, (int) $poll['event_id'], ['organizer'])) {
            return $this->err('Poll not found or access denied.', 404);
        }
        $in = $this->body();
        if (!array_key_exists('is_active', $in)) {
            return $this->err('is_active is required.', 422);
        }
        $active = (bool) $in['is_active'];
        $this->db->transBegin();
        try {
            if ($active) {
                $this->db->table('polls')->where('event_id', $poll['event_id'])->update(['is_active' => 0]);
            }
            $this->db->table('polls')->where('id', (int) $id)->update(['is_active' => $active ? 1 : 0]);
            if (!$this->db->transStatus()) {
                throw new \RuntimeException('Poll update transaction failed.');
            }
            $this->db->transCommit();
        } catch (\Throwable $e) {
            $this->db->transRollback();
            throw $e;
        }
        $poll = $this->db->table('polls')->where('id', (int) $id)->get()->getRowArray();
        $this->publishRealtime('events/' . $poll['event_id'] . '/polls/' . $poll['id'], $this->pollResults($poll));
        return $this->out(['ok' => true]);
    }

    public function votePoll()
    {
        $user = $this->authUser();
        if (!$user) {
            return $this->err('Unauthorized.', 401);
        }
        $in = $this->body();
        $pollId = (int) ($in['poll_id'] ?? 0);
        $option = $this->text($in['option'] ?? '', 150);
        if (!$pollId || !$option) {
            return $this->err('Poll and option are required.', 422);
        }
        $poll = $this->db->table('polls')->where('id', $pollId)->get()->getRowArray();
        if (!$poll || !$this->eventForUser($user, (int) $poll['event_id'])) {
            return $this->err('Poll not found or access denied.', 404);
        }
        $options = json_decode($poll['options'], true) ?: [];
        if (!in_array($option, $options, true)) {
            return $this->err('Selected option is not part of this poll.', 422);
        }

        $this->db->transBegin();
        try {
            $locked = $this->db->query('SELECT * FROM polls WHERE id = ? FOR UPDATE', [$pollId])->getRowArray();
            if (!$locked['is_active']) {
                $this->db->transRollback();
                return $this->err('This poll is closed.', 409);
            }
            $existing = $this->db->table('poll_votes')->where(['poll_id' => $pollId, 'user_id' => $user['id']])->countAllResults();
            if ($existing) {
                $this->db->transRollback();
                return $this->err('You have already voted in this poll.', 409);
            }
            $this->db->table('poll_votes')->insert([
                'poll_id' => $pollId,
                'user_id' => $user['id'],
                'selected_option' => $option,
                'voted_at' => date('Y-m-d H:i:s'),
            ]);
            if (!$this->db->transStatus()) {
                throw new \RuntimeException('Vote transaction failed.');
            }
            $this->db->transCommit();
        } catch (\Throwable $e) {
            $this->db->transRollback();
            if ($this->isDuplicate($e)) {
                return $this->err('You have already voted in this poll.', 409);
            }
            throw $e;
        }
        $result = $this->pollResults($poll);
        $this->publishRealtime('events/' . $poll['event_id'] . '/polls/' . $pollId, $result);
        return $this->out(['ok' => true, 'poll' => $result]);
    }

    public function networking()
    {
        $user = $this->authUser();
        if (!$user) {
            return $this->err('Unauthorized.', 401);
        }
        $eventId = $this->eventId();
        if (!$this->eventForUser($user, $eventId)) {
            return $this->err('Event workspace not found or access denied.', 404);
        }
        $participants = $this->db->table('event_members em')
            ->select('u.id, u.name, u.email, u.role, COALESCE(d.company, "") AS company')
            ->join('users u', 'u.id = em.user_id')
            ->join('delegates d', 'd.user_id = u.id AND d.event_id = em.event_id', 'left')
            ->where('em.event_id', $eventId)
            ->where('em.status', 'active')
            ->where('u.id !=', $user['id'])
            ->groupBy('u.id')
            ->orderBy('u.name', 'ASC')
            ->get()->getResultArray();
        $connections = $this->db->table('networking_connections')
            ->where('event_id', $eventId)
            ->groupStart()
                ->where('requester_id', $user['id'])
                ->orWhere('receiver_id', $user['id'])
            ->groupEnd()
            ->get()->getResultArray();
        $statusMap = [];
        foreach ($connections as $connection) {
            $isRequester = (int) $connection['requester_id'] === (int) $user['id'];
            $otherId = $isRequester
                ? (int) $connection['receiver_id']
                : (int) $connection['requester_id'];
            $statusMap[$otherId] = [
                'id' => (int) $connection['id'],
                'status' => $connection['status'],
                'direction' => $isRequester ? 'outgoing' : 'incoming',
                'note' => (string) ($connection['note'] ?? ''),
                'responded_at' => $connection['responded_at'],
            ];
        }
        foreach ($participants as &$participant) {
            $participant['id'] = (int) $participant['id'];
            $meta = $statusMap[$participant['id']] ?? null;
            $participant['connection_id'] = $meta['id'] ?? null;
            $participant['connection_status'] = $meta['status'] ?? 'none';
            $participant['connection_direction'] = $meta['direction'] ?? null;
            $participant['connection_note'] = $meta['note'] ?? '';
            $participant['responded_at'] = $meta['responded_at'] ?? null;
        }
        unset($participant);
        $requests = $this->db->table('networking_connections n')
            ->select('n.id, n.requester_id, n.note, n.created_at, u.name, u.email, u.role')
            ->join('users u', 'u.id = n.requester_id')
            ->where('n.event_id', $eventId)
            ->where('n.receiver_id', $user['id'])
            ->where('n.status', 'pending')
            ->orderBy('n.created_at', 'DESC')
            ->get()->getResultArray();
        foreach ($requests as &$request) {
            $request['id'] = (int) $request['id'];
            $request['requester_id'] = (int) $request['requester_id'];
        }
        unset($request);
        $sentRequests = $this->db->table('networking_connections n')
            ->select('n.id, n.receiver_id, n.note, n.created_at, u.name, u.email, u.role')
            ->join('users u', 'u.id = n.receiver_id')
            ->where('n.event_id', $eventId)
            ->where('n.requester_id', $user['id'])
            ->where('n.status', 'pending')
            ->orderBy('n.created_at', 'DESC')
            ->get()->getResultArray();
        foreach ($sentRequests as &$sent) {
            $sent['id'] = (int) $sent['id'];
            $sent['receiver_id'] = (int) $sent['receiver_id'];
        }
        unset($sent);
        return $this->out([
            'participants' => $participants,
            'requests' => $requests,
            'sent_requests' => $sentRequests,
            'total_connections' => count(array_filter($connections, fn ($connection) => $connection['status'] === 'connected')),
        ]);
    }

    public function connectUser()
    {
        $user = $this->authUser();
        if (!$user) {
            return $this->err('Unauthorized.', 401);
        }
        $in = $this->body();
        $eventId = $this->eventId($in);
        $receiverId = (int) ($in['receiver_id'] ?? 0);
        if (!$this->eventForUser($user, $eventId)) {
            return $this->err('Event workspace not found or access denied.', 404);
        }
        if (!$receiverId || $receiverId === (int) $user['id'] || !$this->memberRole($eventId, $receiverId)) {
            return $this->err('Receiver is not a participant in this event.', 422);
        }
        $pairKey = min((int) $user['id'], $receiverId) . ':' . max((int) $user['id'], $receiverId);
        $note = $this->text($in['note'] ?? 'Connected via EventIntel', 255);

        $this->db->transBegin();
        try {
            $existing = $this->db->query('SELECT * FROM networking_connections WHERE event_id = ? AND pair_key = ? FOR UPDATE', [$eventId, $pairKey])->getRowArray();
            if (!$existing) {
                $this->db->table('networking_connections')->insert([
                    'event_id' => $eventId,
                    'requester_id' => $user['id'],
                    'receiver_id' => $receiverId,
                    'pair_key' => $pairKey,
                    'status' => 'pending',
                    'note' => $note,
                ]);
            } elseif ($existing['status'] === 'declined') {
                $this->db->table('networking_connections')->where('id', $existing['id'])->update([
                    'requester_id' => $user['id'],
                    'receiver_id' => $receiverId,
                    'status' => 'pending',
                    'note' => $note,
                    'responded_at' => null,
                ]);
            } else {
                $this->db->transRollback();
                return $this->err('A connection or invitation already exists.', 409, ['status' => $existing['status']]);
            }
            if (!$this->db->transStatus()) {
                throw new \RuntimeException('Connection transaction failed.');
            }
            $this->db->transCommit();
        } catch (\Throwable $e) {
            $this->db->transRollback();
            throw $e;
        }
        $totalConnections = (int) $this->db->table('networking_connections')->where(['event_id' => $eventId, 'status' => 'connected'])->countAllResults();
        $this->publishRealtime('events/' . $eventId . '/networking', [
            'updated_at' => time() * 1000,
            'event' => 'request',
            'actor_id' => (int) $user['id'],
            'target_id' => $receiverId,
            'total_connections' => $totalConnections,
        ]);
        return $this->out(['ok' => true, 'status' => 'pending', 'message' => 'Networking invitation sent.']);
    }

    public function respondNetworking($id)
    {
        $user = $this->authUser();
        if (!$user) {
            return $this->err('Unauthorized.', 401);
        }
        $connection = $this->db->table('networking_connections')->where('id', (int) $id)->get()->getRowArray();
        if (!$connection || (int) $connection['receiver_id'] !== (int) $user['id'] || !$this->eventForUser($user, (int) $connection['event_id'])) {
            return $this->err('Invitation not found or access denied.', 404);
        }
        $in = $this->body();
        $action = $this->text($in['action'] ?? '', 20);
        if (!in_array($action, ['accept', 'decline'], true)) {
            return $this->err('Action must be accept or decline.', 422);
        }
        if ($connection['status'] !== 'pending') {
            return $this->err('This invitation has already been answered.', 409);
        }
        $nextStatus = $action === 'accept' ? 'connected' : 'declined';
        $this->db->table('networking_connections')->where('id', (int) $id)->update([
            'status' => $nextStatus,
            'responded_at' => date('Y-m-d H:i:s'),
        ]);
        $eventId = (int) $connection['event_id'];
        $totalConnections = (int) $this->db->table('networking_connections')->where(['event_id' => $eventId, 'status' => 'connected'])->countAllResults();
        $this->publishRealtime('events/' . $eventId . '/networking', [
            'updated_at' => time() * 1000,
            'event' => $action,
            'actor_id' => (int) $user['id'],
            'target_id' => (int) $connection['requester_id'],
            'total_connections' => $totalConnections,
        ]);
        return $this->out(['ok' => true, 'status' => $nextStatus]);
    }

    public function stats()
    {
        $user = $this->authUser();
        if (!$user) {
            return $this->err('Unauthorized.', 401);
        }
        $eventId = $this->eventId();
        $event = $this->eventForUser($user, $eventId);
        if (!$event) {
            return $this->err('Event workspace not found or access denied.', 404);
        }
        $registered = (int) $this->db->table('delegates')->where('event_id', $eventId)->countAllResults();
        $sessionCheckins = (int) $this->db->table('checkins')->where('event_id', $eventId)->countAllResults();
        $checkins = (int) $this->db->table('checkins')->select('COUNT(DISTINCT delegate_id) AS total')->where('event_id', $eventId)->get()->getRowArray()['total'];
        $leadBuilder = $this->db->table('leads')->where('event_id', $eventId);
        if ($user['role'] === 'sponsor') {
            $leadBuilder->where('sponsor_id', $user['id']);
        }
        $leads = (int) $leadBuilder->countAllResults();
        $connections = (int) $this->db->table('networking_connections')->where(['event_id' => $eventId, 'status' => 'connected'])->countAllResults();
        $votes = (int) $this->db->table('poll_votes pv')->join('polls p', 'p.id = pv.poll_id')->where('p.event_id', $eventId)->countAllResults();
        $sessions = $this->db->table('sessions')->where('event_id', $eventId)->orderBy('start_time')->get()->getResultArray();
        $sessionStats = [];
        $heatmap = [];
        foreach ($sessions as $session) {
            $checkinCount = (int) $this->db->table('checkins')->where('session_id', $session['id'])->countAllResults();
            $capacity = (int) $session['capacity'];
            $occupancyPct = $capacity > 0 ? min(100, round(($checkinCount / $capacity) * 100, 1)) : 0;
            $attRate = $registered > 0 ? min(100, round(($checkinCount / $registered) * 100, 1)) : 0;
            $sessionStats[] = [
                'id' => (int) $session['id'],
                'title' => $session['title'],
                'speaker' => $session['speaker_name'],
                'room' => $session['room'],
                'track' => $session['track'] ?? '',
                'start_time' => $session['start_time'],
                'end_time' => $session['end_time'],
                'capacity' => $capacity,
                'checkin_count' => $checkinCount,
                'occupancy_pct' => $occupancyPct,
                'attendance_rate' => $attRate,
            ];
            $heatmap[] = [
                'session_id' => (int) $session['id'],
                'title' => $session['title'],
                'track' => $session['track'] ?? 'General',
                'room' => $session['room'] ?? '',
                'start_time' => substr((string) $session['start_time'], 0, 5),
                'end_time' => substr((string) $session['end_time'], 0, 5),
                'capacity' => $capacity,
                'checkins' => $checkinCount,
                'occupancy_pct' => $occupancyPct,
                'attendance_rate' => $attRate,
                'engagement_score' => round(($occupancyPct * 0.6) + ($attRate * 0.4), 1),
            ];
        }
        $hourlyRows = $this->db->table('checkins')
            ->select('HOUR(checked_at) AS hour_slot, COUNT(*) AS total')
            ->where('event_id', $eventId)
            ->groupBy('HOUR(checked_at)')
            ->orderBy('hour_slot', 'ASC')
            ->get()->getResultArray();
        $hourlyCheckins = [];
        foreach ($hourlyRows as $hr) {
            $hourlyCheckins[] = [
                'hour' => (int) $hr['hour_slot'],
                'label' => str_pad((string) $hr['hour_slot'], 2, '0', STR_PAD_LEFT) . ':00',
                'count' => (int) $hr['total'],
            ];
        }
        $recent = [];
        if (in_array($user['role'], ['organizer', 'speaker'], true)) {
            $recent = $this->db->table('checkins c')
                ->select('c.id, d.name, s.title AS session, c.checked_at')
                ->join('delegates d', 'd.id = c.delegate_id')
                ->join('sessions s', 's.id = c.session_id')
                ->where('c.event_id', $eventId)
                ->orderBy('c.checked_at', 'DESC')
                ->limit(14)
                ->get()->getResultArray();
            foreach ($recent as &$row) {
                $row['id'] = (int) $row['id'];
            }
            unset($row);
        }

        $eventData = [
            'id' => $eventId,
            'name' => $event['name'],
            'event_date' => $event['event_date'],
            'venue' => $event['venue'],
            'description' => $event['description'],
            'status' => $event['status'],
        ];
        $sponsor = null;
        if ($user['role'] === 'organizer') {
            $revenue = (float) $event['total_revenue'];
            $cost = (float) $event['total_cost'];
            $eventData['revenue'] = $revenue;
            $eventData['cost'] = $cost;
            $eventData['roi_pct'] = $cost > 0 ? round((($revenue - $cost) / $cost) * 100, 1) : 0;
            $package = $this->db->table('sponsor_packages')->select('COALESCE(SUM(investment),0) AS investment, COALESCE(SUM(value_per_lead),0) AS lead_value')->where('event_id', $eventId)->get()->getRowArray();
            $eventData['sponsor_investment'] = (float) $package['investment'];
        } elseif ($user['role'] === 'sponsor') {
            $package = $this->db->table('sponsor_packages')->where(['event_id' => $eventId, 'sponsor_id' => $user['id']])->get()->getRowArray();
            $investment = (float) ($package['investment'] ?? 0);
            $leadValue = (float) ($package['value_per_lead'] ?? 0);
            $pipeline = $leads * $leadValue;
            $sponsor = [
                'package_name' => $package['package_name'] ?? 'Corporate Sponsor',
                'investment' => $investment,
                'value_per_lead' => $leadValue,
                'pipeline_value' => $pipeline,
                'cost_per_lead' => $leads > 0 ? $investment / $leads : null,
                'roi_pct' => $investment > 0 ? round((($pipeline - $investment) / $investment) * 100, 1) : 0,
            ];
        }

        return $this->out([
            'registered' => $registered,
            'checkins' => $checkins,
            'session_checkins' => $sessionCheckins,
            'attendance_rate' => $registered > 0 ? round(($checkins / $registered) * 100, 1) : 0,
            'leads' => $leads,
            'connections' => $connections,
            'poll_votes' => $votes,
            'event' => $eventData,
            'sponsor' => $sponsor,
            'sessions' => $sessionStats,
            'heatmap' => $heatmap,
            'hourly_checkins' => $hourlyCheckins,
            'recent_checkins' => $recent,
        ]);
    }

    public function myPass()
    {
        $user = $this->authUser(['delegate']);
        if (!$user) {
            return $this->err('Delegate access required.', 403);
        }
        $eventId = $this->eventId();
        if (!$this->eventForUser($user, $eventId, ['delegate'])) {
            return $this->err('Event pass not found or access denied.', 404);
        }
        $delegate = $this->db->table('delegates')->where(['event_id' => $eventId, 'user_id' => $user['id']])->get()->getRowArray();
        if (!$delegate) {
            return $this->err('Delegate pass not found.', 404);
        }
        $event = $this->db->table('events')->where('id', $eventId)->get()->getRowArray();
        $attended = $this->db->table('checkins c')
            ->select('s.title, s.speaker_name, s.room, c.checked_at')
            ->join('sessions s', 's.id = c.session_id')
            ->where(['c.delegate_id' => $delegate['id'], 's.event_id' => $eventId])
            ->orderBy('c.checked_at', 'DESC')
            ->get()->getResultArray();
        return $this->out([
            'pass_code' => $delegate['pass_code'],
            'name' => $delegate['name'],
            'email' => $delegate['email'],
            'company' => $delegate['company'],
            'phone' => $delegate['phone'],
            'designation' => $delegate['designation'],
            'event' => $this->publicEvent($event),
            'attended' => $attended,
        ]);
    }

    public function saveSponsorPackage()
    {
        $user = $this->authUser(['sponsor', 'organizer']);
        if (!$user) {
            return $this->err('Sponsor or organizer access required.', 403);
        }
        $in = $this->body();
        $eventId = $this->eventId($in);
        $sponsorId = $user['role'] === 'sponsor' ? (int) $user['id'] : (int) ($in['sponsor_id'] ?? 0);
        if (!$this->eventForUser($user, $eventId)) {
            return $this->err('Event workspace not found or access denied.', 404);
        }
        if ($user['role'] === 'organizer') {
            $sponsor = $this->db->table('users')->where('id', $sponsorId)->get()->getRowArray();
            if (!$sponsor || $sponsor['role'] !== 'sponsor' || !$this->memberRole($eventId, $sponsorId)) {
                return $this->err('Sponsor is not a member of this event.', 422);
            }
        }
        $investment = max(0, (float) ($in['investment'] ?? 0));
        $leadValue = max(0, (float) ($in['value_per_lead'] ?? 0));
        $packageName = $this->text($in['package_name'] ?? 'Corporate Sponsor', 120);
        $existing = $this->db->table('sponsor_packages')->where(['event_id' => $eventId, 'sponsor_id' => $sponsorId])->get()->getRowArray();
        $data = [
            'package_name' => $packageName,
            'investment' => $investment,
            'value_per_lead' => $leadValue,
        ];
        if ($existing) {
            $this->db->table('sponsor_packages')->where('id', $existing['id'])->update($data);
        } else {
            $this->db->table('sponsor_packages')->insert(array_merge($data, ['event_id' => $eventId, 'sponsor_id' => $sponsorId]));
        }
        return $this->out(['ok' => true]);
    }

    public function reminders()
    {
        $user = $this->authUser(['organizer']);
        if (!$user) {
            return $this->err('Organizer access required.', 403);
        }
        $eventId = $this->eventId();
        if (!$this->eventForUser($user, $eventId, ['organizer'])) {
            return $this->err('Event workspace not found or access denied.', 404);
        }
        $rows = $this->db->table('delegates')->select('id, name, email, pass_code')->where('event_id', $eventId)->orderBy('name')->get()->getResultArray();
        foreach ($rows as &$row) {
            $row['id'] = (int) $row['id'];
        }
        return $this->out(['event_id' => $eventId, 'recipients' => $rows]);
    }

    public function logReminders()
    {
        $user = $this->authUser(['organizer']);
        if (!$user) {
            return $this->err('Organizer access required.', 403);
        }
        $in = $this->body();
        $eventId = $this->eventId($in);
        if (!$this->eventForUser($user, $eventId, ['organizer'])) {
            return $this->err('Event workspace not found or access denied.', 404);
        }
        $sent = max(0, (int) ($in['sent_count'] ?? 0));
        $failed = max(0, (int) ($in['failed_count'] ?? 0));
        if ($sent + $failed === 0) {
            return $this->err('No reminder delivery results supplied.', 422);
        }
        $this->db->table('email_notifications')->insert([
            'event_id' => $eventId,
            'type' => 'reminder',
            'recipient' => 'batch',
            'status' => $sent > 0 ? 'summary' : 'failed',
        ]);
        return $this->out(['ok' => true, 'sent_count' => $sent, 'failed_count' => $failed]);
    }

    public function logEmail()
    {
        $user = $this->authUser();
        if (!$user) {
            return $this->err('Unauthorized.', 401);
        }
        $in = $this->body();
        $eventId = $this->eventId($in);
        if (!$this->eventForUser($user, $eventId)) {
            return $this->err('Event workspace not found or access denied.', 404);
        }
        $type = $this->text($in['type'] ?? 'confirmation', 20);
        $status = $this->text($in['status'] ?? 'sent', 20);
        $recipient = strtolower($this->text($in['recipient'] ?? '', 120));
        $delegateId = (int) ($in['delegate_id'] ?? 0) ?: null;
        if (!in_array($type, ['confirmation', 'reminder'], true) || !in_array($status, ['sent', 'failed'], true) || !filter_var($recipient, FILTER_VALIDATE_EMAIL)) {
            return $this->err('Valid email type, status and recipient are required.', 422);
        }
        if ($user['role'] !== 'organizer' && $recipient !== strtolower((string) $user['email'])) {
            return $this->err('You can only log email delivery for your own account.', 403);
        }
        if ($delegateId) {
            $delegate = $this->db->table('delegates')->where(['id' => $delegateId, 'event_id' => $eventId])->get()->getRowArray();
            if (!$delegate) {
                $delegateId = null;
            }
        }
        $this->db->table('email_notifications')->insert([
            'event_id' => $eventId,
            'delegate_id' => $delegateId,
            'type' => $type,
            'recipient' => $recipient,
            'status' => $status,
        ]);
        return $this->out(['ok' => true, 'id' => (int) $this->db->insertID()], 201);
    }

    public function emailLogs()
    {
        $user = $this->authUser(['organizer']);
        if (!$user) {
            return $this->err('Organizer access required.', 403);
        }
        $eventId = $this->eventId();
        if (!$this->eventForUser($user, $eventId, ['organizer'])) {
            return $this->err('Event workspace not found or access denied.', 404);
        }
        $rows = $this->db->table('email_notifications')
            ->where('event_id', $eventId)
            ->orderBy('sent_at', 'DESC')
            ->limit(25)
            ->get()->getResultArray();
        foreach ($rows as &$row) {
            $row['id'] = (int) $row['id'];
            $row['event_id'] = (int) $row['event_id'];
            $row['delegate_id'] = $row['delegate_id'] ? (int) $row['delegate_id'] : null;
        }
        return $this->out($rows);
    }
}
