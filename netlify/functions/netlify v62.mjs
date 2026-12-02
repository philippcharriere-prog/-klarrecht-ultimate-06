
import { neon } from '@neondatabase/serverless';
import { jwtVerify } from 'jose';
import { randomUUID } from 'node:crypto';

const response = (statusCode, data) => ({
  statusCode,
  headers: {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store'
  },
  body: JSON.stringify(data)
});

const clean = (value, max = 2000) =>
  String(value ?? '').trim().slice(0, max);

const validId = value =>
  /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
    .test(String(value || ''));

const roles = [
  'Leitung',
  'Stv. Leitung',
  'Bürokraft',
  'Anwalt',
  'Mandant',
  'Richter',
  'Polizei',
  'Rettungsdienst'
];

const employeeRoles = [
  'Leitung',
  'Stv. Leitung',
  'Bürokraft',
  'Anwalt'
];

const isManagement = role =>
  ['Leitung', 'Stv. Leitung'].includes(role);

const isEmployee = role =>
  employeeRoles.includes(role);

async function initialize(q) {

  // Erweiterte Benutzerprofile
  await q`
    CREATE TABLE IF NOT EXISTS kr62_profiles (
      user_id UUID PRIMARY KEY REFERENCES kr_users(id),
      avatar_data TEXT,
      avatar_mime TEXT,
      theme TEXT NOT NULL DEFAULT 'dark',
      accent_color TEXT NOT NULL DEFAULT '#d4af37',
      background TEXT NOT NULL DEFAULT 'court',
      updated_at TIMESTAMPTZ DEFAULT now()
    )
  `;

  // Mitarbeiter-Personalakten
  await q`
    CREATE TABLE IF NOT EXISTS kr62_personnel (
      user_id UUID PRIMARY KEY REFERENCES kr_users(id),
      hired_at TIMESTAMPTZ,
      terminated_at TIMESTAMPTZ,
      termination_reason TEXT,
      terminated_by UUID REFERENCES kr_users(id),
      notes TEXT NOT NULL DEFAULT ''
    )
  `;

  // Nachvollziehbare Verwaltungsaktionen
  await q`
    CREATE TABLE IF NOT EXISTS kr62_audit (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      actor_id UUID REFERENCES kr_users(id),
      target_id UUID REFERENCES kr_users(id),
      action TEXT NOT NULL,
      details TEXT NOT NULL DEFAULT '',
      created_at TIMESTAMPTZ DEFAULT now()
    )
  `;

  // Rollenberechtigungen
  await q`
    CREATE TABLE IF NOT EXISTS kr62_permissions (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id UUID NOT NULL REFERENCES kr_users(id),
      permission TEXT NOT NULL,
      enabled BOOLEAN NOT NULL DEFAULT true,
      UNIQUE(user_id, permission)
    )
  `;

  // Erweiterte Fallinformationen
  await q`
    CREATE TABLE IF NOT EXISTS kr62_case_details (
      case_id UUID PRIMARY KEY REFERENCES kr60_cases(id),
      case_number TEXT UNIQUE,
      priority TEXT NOT NULL DEFAULT 'Normal',
      assigned_to UUID REFERENCES kr_users(id),
      updated_at TIMESTAMPTZ DEFAULT now()
    )
  `;

  // Chronologische Aktenereignisse
  await q`
    CREATE TABLE IF NOT EXISTS kr62_case_events (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      case_id UUID NOT NULL REFERENCES kr60_cases(id),
      actor_id UUID REFERENCES kr_users(id),
      event_type TEXT NOT NULL,
      description TEXT NOT NULL,
      created_at TIMESTAMPTZ DEFAULT now()
    )
  `;

  // Gerichtstermine
  await q`
    CREATE TABLE IF NOT EXISTS kr62_hearings (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      case_id UUID REFERENCES kr60_cases(id),
      title TEXT NOT NULL,
      judge_name TEXT,
      location TEXT,
      starts_at TIMESTAMPTZ NOT NULL,
      status TEXT NOT NULL DEFAULT 'Geplant',
      created_by UUID REFERENCES kr_users(id),
      created_at TIMESTAMPTZ DEFAULT now()
    )
  `;

  // Aufgabenverwaltung
  await q`
    CREATE TABLE IF NOT EXISTS kr62_tasks (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      assigned_to UUID REFERENCES kr_users(id),
      created_by UUID REFERENCES kr_users(id),
      due_at TIMESTAMPTZ,
      priority TEXT NOT NULL DEFAULT 'Normal',
      status TEXT NOT NULL DEFAULT 'Offen',
      created_at TIMESTAMPTZ DEFAULT now()
    )
  `;

  // Wiederherstellbare Löschvorgänge
  await q`
    CREATE TABLE IF NOT EXISTS kr62_trash (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      object_type TEXT NOT NULL,
      object_id UUID NOT NULL,
      deleted_by UUID REFERENCES kr_users(id),
      deleted_at TIMESTAMPTZ DEFAULT now(),
      restored_at TIMESTAMPTZ
    )
  `;
}

async function audit(q, actor, target, action, details = '') {
  await q`
    INSERT INTO kr62_audit (
      actor_id,
      target_id,
      action,
      details
    )
    VALUES (
      ${actor},
      ${target},
      ${action},
      ${details}
    )
  `;
}

export const handler = async event => {
  try {

    if (
      !process.env.DATABASE_URL ||
      !process.env.JWT_SECRET ||
      process.env.JWT_SECRET.length < 32
    ) {
      return response(503, {
        error: 'Server-Konfiguration fehlt'
      });
    }

    const q = neon(process.env.DATABASE_URL);
    const method = event.httpMethod || 'GET';

    const path = (event.path || '')
      .split('/v62/')[1] || '';

    if (method === 'OPTIONS') {
      return response(200, { ok: true });
    }

    let body = {};

    try {
      body = event.body
        ? JSON.parse(event.body)
        : {};
    } catch {
      return response(400, {
        error: 'Ungültige JSON-Daten'
      });
    }

    let jwt;

    try {
      const token = (
        event.headers?.authorization ||
        event.headers?.Authorization ||
        ''
      ).replace(/^Bearer\s+/i, '');

      const verified = await jwtVerify(
        token,
        new TextEncoder().encode(
          process.env.JWT_SECRET
        )
      );

      jwt = verified.payload;

    } catch {
      return response(401, {
        error: 'Bitte anmelden'
      });
    }

    if (!validId(jwt.sub)) {
      return response(401, {
        error: 'Ungültiges Benutzerkonto'
      });
    }

    const users = await q`
      SELECT id, username, role
      FROM kr_users
      WHERE id = ${jwt.sub}
        AND active = true
        AND deleted_at IS NULL
      LIMIT 1
    `;

    if (!users.length) {
      return response(401, {
        error: 'Benutzerkonto nicht aktiv'
      });
    }

    const me = users[0];

    const lead = me.role === 'Leitung';
    const management = isManagement(me.role);
    const employee = isEmployee(me.role);

    const forbidden = () =>
      response(403, {
        error: 'Keine Berechtigung'
      });

    await initialize(q);

    // Die API-Funktionen folgen in Teil 2 bis 6.

    // ========================================
    // KLARRECHT ULTIMATE 6.2
    // TEIL 2: BENUTZER & PERSONAL
    // ========================================

    // Hilfsfunktion: Zielkonto abrufen
    async function getTarget(userId) {
      if (!validId(userId)) return null;

      const rows = await q`
        SELECT id, username, role, active, deleted_at
        FROM kr_users
        WHERE id = ${userId}
        LIMIT 1
      `;

      return rows[0] || null;
    }

    // Berechtigungsprüfung für Personalverwaltung
    function canManageTarget(target, action) {
      if (!management || !target) return false;

      // Eigenes Konto schützen
      if (target.id === me.id) return false;

      // Nur Leitung darf stellvertretende Leitung verwalten
      if (
        target.role === 'Stv. Leitung' &&
        !lead
      ) {
        return false;
      }

      // Leitungskonten können über diese API
      // weder gelöscht noch gesperrt werden.
      if (target.role === 'Leitung') {
        return false;
      }

      if (
        action === 'promote-deputy' &&
        !lead
      ) {
        return false;
      }

      return true;
    }

    // ----------------------------------------
    // BENUTZERÜBERSICHT
    // GET /v62/users
    // ----------------------------------------

    if (path === 'users' && method === 'GET') {
      if (!management) return forbidden();

      const result = await q`
        SELECT
          u.id,
          u.username,
          u.role,
          u.active,
          u.deleted_at,
          p.hired_at,
          p.terminated_at,
          p.termination_reason
        FROM kr_users u
        LEFT JOIN kr62_personnel p
          ON p.user_id = u.id
        ORDER BY u.username ASC
      `;

      return response(200, {
        users: result
      });
    }

    // ----------------------------------------
    // EINZELNES BENUTZERPROFIL
    // GET /v62/users/:id
    // ----------------------------------------

    if (
      path.startsWith('users/') &&
      method === 'GET'
    ) {
      if (!management) return forbidden();

      const userId = path.split('/')[1];

      if (!validId(userId)) {
        return response(400, {
          error: 'Ungültige Benutzer-ID'
        });
      }

      const result = await q`
        SELECT
          u.id,
          u.username,
          u.role,
          u.active,
          u.deleted_at,
          p.hired_at,
          p.terminated_at,
          p.termination_reason,
          p.notes
        FROM kr_users u
        LEFT JOIN kr62_personnel p
          ON p.user_id = u.id
        WHERE u.id = ${userId}
        LIMIT 1
      `;

      if (!result.length) {
        return response(404, {
          error: 'Benutzer nicht gefunden'
        });
      }

      return response(200, {
        user: result[0]
      });
    }

    // ----------------------------------------
    // ROLLE ÄNDERN / MITARBEITER EINSTELLEN
    // POST /v62/users/role
    //
    // Body:
    // {
    //   "user_id": "...",
    //   "role": "Anwalt"
    // }
    // ----------------------------------------

    if (
      path === 'users/role' &&
      method === 'POST'
    ) {
      if (!management) return forbidden();

      const userId = body.user_id;
      const newRole = clean(body.role, 50);

      if (!roles.includes(newRole)) {
        return response(400, {
          error: 'Ungültige Rolle'
        });
      }

      const target = await getTarget(userId);

      if (!target) {
        return response(404, {
          error: 'Benutzer nicht gefunden'
        });
      }

      if (
        !canManageTarget(
          target,
          newRole === 'Stv. Leitung'
            ? 'promote-deputy'
            : 'change-role'
        )
      ) {
        return forbidden();
      }

      // Leitung darf nur durch gesondertes,
      // geschütztes Verfahren ernannt werden.
      if (newRole === 'Leitung') {
        return response(403, {
          error:
            'Ernennung zur Leitung ist hier gesperrt'
        });
      }

      // Keine Rollenänderung bei deaktivierten Konten
      if (!target.active || target.deleted_at) {
        return response(409, {
          error:
            'Konto muss zuerst wiederhergestellt werden'
        });
      }

      await q`
        UPDATE kr_users
        SET role = ${newRole}
        WHERE id = ${userId}
      `;

      if (isEmployee(newRole)) {
        await q`
          INSERT INTO kr62_personnel (
            user_id,
            hired_at
          )
          VALUES (
            ${userId},
            now()
          )
          ON CONFLICT (user_id)
          DO UPDATE SET
            hired_at = COALESCE(
              kr62_personnel.hired_at,
              now()
            ),
            terminated_at = NULL,
            termination_reason = NULL,
            terminated_by = NULL
        `;
      }

      await audit(
        q,
        me.id,
        userId,
        'ROLE_CHANGED',
        `${target.role} -> ${newRole}`
      );

      return response(200, {
        ok: true,
        message: 'Benutzerrolle geändert',
        role: newRole
      });
    }

    // ----------------------------------------
    // MITARBEITER KÜNDIGEN
    // POST /v62/users/terminate
    //
    // Body:
    // {
    //   "user_id": "...",
    //   "reason": "Kündigungsgrund"
    // }
    // ----------------------------------------

    if (
      path === 'users/terminate' &&
      method === 'POST'
    ) {
      if (!management) return forbidden();

      const userId = body.user_id;
      const reason = clean(body.reason, 3000);

      if (reason.length < 5) {
        return response(400, {
          error:
            'Bitte einen Kündigungsgrund angeben'
        });
      }

      const target = await getTarget(userId);

      if (!target) {
        return response(404, {
          error: 'Mitarbeiter nicht gefunden'
        });
      }

      if (!canManageTarget(target, 'terminate')) {
        return forbidden();
      }

      if (!isEmployee(target.role)) {
        return response(400, {
          error: 'Benutzer ist kein Mitarbeiter'
        });
      }

      if (!target.active || target.deleted_at) {
        return response(409, {
          error: 'Konto ist bereits deaktiviert'
        });
      }

      // Mitarbeiterkonto deaktivieren
      await q`
        UPDATE kr_users
        SET active = false
        WHERE id = ${userId}
          AND active = true
      `;

      // Kündigung dokumentieren
      await q`
        INSERT INTO kr62_personnel (
          user_id,
          terminated_at,
          termination_reason,
          terminated_by
        )
        VALUES (
          ${userId},
          now(),
          ${reason},
          ${me.id}
        )
        ON CONFLICT (user_id)
        DO UPDATE SET
          terminated_at = now(),
          termination_reason = ${reason},
          terminated_by = ${me.id}
      `;

      await audit(
        q,
        me.id,
        userId,
        'EMPLOYEE_TERMINATED',
        reason
      );

      return response(200, {
        ok: true,
        message:
          'Mitarbeiter gekündigt und Konto deaktiviert'
      });
    }

    // ----------------------------------------
    // ACCOUNT SPERREN
    // POST /v62/users/suspend
    // ----------------------------------------

    if (
      path === 'users/suspend' &&
      method === 'POST'
    ) {
      if (!management) return forbidden();

      const userId = body.user_id;
      const reason = clean(body.reason, 2000);

      const target = await getTarget(userId);

      if (!target) {
        return response(404, {
          error: 'Benutzer nicht gefunden'
        });
      }

      if (!canManageTarget(target, 'suspend')) {
        return forbidden();
      }

      if (target.deleted_at) {
        return response(409, {
          error: 'Konto wurde bereits gelöscht'
        });
      }

      if (!target.active) {
        return response(409, {
          error: 'Konto ist bereits gesperrt'
        });
      }

      await q`
        UPDATE kr_users
        SET active = false
        WHERE id = ${userId}
          AND active = true
      `;

      await audit(
        q,
        me.id,
        userId,
        'ACCOUNT_SUSPENDED',
        reason || 'Keine Begründung angegeben'
      );

      return response(200, {
        ok: true,
        message: 'Benutzerkonto gesperrt'
      });
    }

    // ----------------------------------------
    // ACCOUNT LÖSCHEN (SOFT DELETE)
    // POST /v62/users/delete
    // ----------------------------------------

    if (
      path === 'users/delete' &&
      method === 'POST'
    ) {
      if (!management) return forbidden();

      const userId = body.user_id;
      const reason = clean(body.reason, 2000);

      if (reason.length < 5) {
        return response(400, {
          error: 'Löschgrund erforderlich'
        });
      }

      const target = await getTarget(userId);

      if (!target) {
        return response(404, {
          error: 'Benutzer nicht gefunden'
        });
      }

      if (!canManageTarget(target, 'delete')) {
        return forbidden();
      }

      if (target.deleted_at) {
        return response(409, {
          error: 'Konto ist bereits gelöscht'
        });
      }

      // Bestehende Datensätze bleiben erhalten.
      await q`
        UPDATE kr_users
        SET
          active = false,
          deleted_at = now()
        WHERE id = ${userId}
          AND deleted_at IS NULL
      `;

      await q`
        INSERT INTO kr62_trash (
          object_type,
          object_id,
          deleted_by
        )
        VALUES (
          'user',
          ${userId},
          ${me.id}
        )
      `;

      await audit(
        q,
        me.id,
        userId,
        'ACCOUNT_DELETED',
        reason
      );

      return response(200, {
        ok: true,
        message:
          'Benutzerkonto deaktiviert und zur Wiederherstellung vorgemerkt'
      });
    }

    // ----------------------------------------
    // ACCOUNT WIEDERHERSTELLEN
    // POST /v62/users/restore
    // ----------------------------------------

    if (
      path === 'users/restore' &&
      method === 'POST'
    ) {
      if (!management) return forbidden();

      const userId = body.user_id;
      const target = await getTarget(userId);

      if (!target) {
        return response(404, {
          error: 'Benutzer nicht gefunden'
        });
      }

      if (!canManageTarget(target, 'restore')) {
        return forbidden();
      }

      if (target.active && !target.deleted_at) {
        return response(409, {
          error: 'Konto ist bereits aktiv'
        });
      }

      await q`
        UPDATE kr_users
        SET
          active = true,
          deleted_at = NULL
        WHERE id = ${userId}
      `;

      await q`
        UPDATE kr62_trash
        SET restored_at = now()
        WHERE object_type = 'user'
          AND object_id = ${userId}
          AND restored_at IS NULL
      `;

      await audit(
        q,
        me.id,
        userId,
        'ACCOUNT_RESTORED',
        'Benutzerkonto wiederhergestellt'
      );

      return response(200, {
        ok: true,
        message: 'Benutzerkonto wiederhergestellt'
      });
    }

    // ----------------------------------------
    // PERSONALAKTE
    // GET /v62/personnel/:id
    // ----------------------------------------

    if (
      path.startsWith('personnel/') &&
      method === 'GET'
    ) {
      if (!management) return forbidden();

      const userId = path.split('/')[1];

      if (!validId(userId)) {
        return response(400, {
          error: 'Ungültige Benutzer-ID'
        });
      }

      const target = await getTarget(userId);

      if (!target) {
        return response(404, {
          error: 'Benutzer nicht gefunden'
        });
      }

      if (
        target.role === 'Leitung' && !lead
      ) {
        return forbidden();
      }

      const personnel = await q`
        SELECT *
        FROM kr62_personnel
        WHERE user_id = ${userId}
        LIMIT 1
      `;

      const history = await q`
        SELECT
          action,
          details,
          created_at
        FROM kr62_audit
        WHERE target_id = ${userId}
        ORDER BY created_at DESC
        LIMIT 100
      `;

      return response(200, {
        user: target,
        personnel: personnel[0] || null,
        history
      });
    }

    // ========================================
    // ENDE TEIL 2
    // TEIL 3 WIRD HIER ANGEFÜGT
    // ========================================
  
    // ========================================
    // KLARRECHT ULTIMATE 6.2
    // TEIL 3: PROFILE & DESIGN
    // ========================================

    const allowedThemes = ['dark', 'light'];

    const allowedBackgrounds = [
      'court',
      'justitia',
      'office',
      'none'
    ];

    const allowedFrames = [
      'standard',
      'silver',
      'gold',
      'neon'
    ];

    const colorPattern = /^#[0-9a-fA-F]{6}$/;

    // ----------------------------------------
    // ZUSÄTZLICHE PROFILFELDER
    // ----------------------------------------

    await q`
      ALTER TABLE kr62_profiles
      ADD COLUMN IF NOT EXISTS frame TEXT
      NOT NULL DEFAULT 'standard'
    `;

    await q`
      ALTER TABLE kr62_profiles
      ADD COLUMN IF NOT EXISTS bio TEXT
      NOT NULL DEFAULT ''
    `;

    await q`
      ALTER TABLE kr62_profiles
      ADD COLUMN IF NOT EXISTS display_name TEXT
      NOT NULL DEFAULT ''
    `;

    await q`
      CREATE TABLE IF NOT EXISTS kr62_design_settings (
        id INTEGER PRIMARY KEY,
        theme TEXT NOT NULL DEFAULT 'dark',
        background TEXT NOT NULL DEFAULT 'court',
        accent_color TEXT NOT NULL DEFAULT '#d4af37',
        updated_by UUID REFERENCES kr_users(id),
        updated_at TIMESTAMPTZ DEFAULT now(),
        CHECK (id = 1)
      )
    `;

    await q`
      INSERT INTO kr62_design_settings (id)
      VALUES (1)
      ON CONFLICT (id) DO NOTHING
    `;

    // ----------------------------------------
    // PROFIL ANLEGEN, FALLS NICHT VORHANDEN
    // ----------------------------------------

    await q`
      INSERT INTO kr62_profiles (user_id)
      VALUES (${me.id})
      ON CONFLICT (user_id) DO NOTHING
    `;

    // ----------------------------------------
    // EIGENES PROFIL
    // GET /v62/profile
    // ----------------------------------------

    if (path === 'profile' && method === 'GET') {

      const profiles = await q`
        SELECT
          p.user_id,
          p.display_name,
          p.bio,
          p.theme,
          p.background,
          p.accent_color,
          p.frame,
          p.avatar_mime,
          p.updated_at,
          (p.avatar_data IS NOT NULL) AS has_avatar
        FROM kr62_profiles p
        WHERE p.user_id = ${me.id}
        LIMIT 1
      `;

      return response(200, {
        user: me,
        profile: profiles[0] || null
      });
    }

    // ----------------------------------------
    // PROFILBILD HOCHLADEN / ÄNDERN
    // POST /v62/profile/avatar
    //
    // JSON:
    // {
    //   "mime": "image/png",
    //   "data": "BASE64..."
    // }
    // ----------------------------------------

    if (
      path === 'profile/avatar' &&
      method === 'POST'
    ) {

      const mime = clean(body.mime, 50);

      const allowedMime = [
        'image/png',
        'image/jpeg',
        'image/webp'
      ];

      if (!allowedMime.includes(mime)) {
        return response(400, {
          error:
            'Nur PNG, JPG und WebP sind erlaubt'
        });
      }

      const encoded = String(body.data || '');

      if (
        !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded) ||
        encoded.length % 4 !== 0
      ) {
        return response(400, {
          error: 'Ungültige Bilddaten'
        });
      }

      // Höchstens 2 MB nach Base64-Dekodierung.
      const bytes = Buffer.from(encoded, 'base64');

      if (
        bytes.length === 0 ||
        bytes.length > 2 * 1024 * 1024
      ) {
        return response(413, {
          error: 'Profilbild darf maximal 2 MB groß sein'
        });
      }

      // Dateisignatur prüfen
      const isPNG =
        bytes.length >= 8 &&
        bytes.subarray(0, 8).equals(
          Buffer.from([
            137, 80, 78, 71, 13, 10, 26, 10
          ])
        );

      const isJPEG =
        bytes.length >= 3 &&
        bytes[0] === 255 &&
        bytes[1] === 216 &&
        bytes[2] === 255;

      const isWEBP =
        bytes.length >= 12 &&
        bytes.toString('ascii', 0, 4) === 'RIFF' &&
        bytes.toString('ascii', 8, 12) === 'WEBP';

      const validImage =
        (mime === 'image/png' && isPNG) ||
        (mime === 'image/jpeg' && isJPEG) ||
        (mime === 'image/webp' && isWEBP);

      if (!validImage) {
        return response(400, {
          error: 'Bildformat stimmt nicht mit Datei überein'
        });
      }

      await q`
        UPDATE kr62_profiles
        SET
          avatar_data = ${encoded},
          avatar_mime = ${mime},
          updated_at = now()
        WHERE user_id = ${me.id}
      `;

      return response(200, {
        ok: true,
        message: 'Profilbild gespeichert'
      });
    }

    // ----------------------------------------
    // PROFILBILD ENTFERNEN
    // DELETE /v62/profile/avatar
    // ----------------------------------------

    if (
      path === 'profile/avatar' &&
      method === 'DELETE'
    ) {

      await q`
        UPDATE kr62_profiles
        SET
          avatar_data = NULL,
          avatar_mime = NULL,
          updated_at = now()
        WHERE user_id = ${me.id}
      `;

      return response(200, {
        ok: true,
        message: 'Profilbild entfernt'
      });
    }

    // ----------------------------------------
    // PROFILBILD ABRUFEN
    // GET /v62/avatar/:userId
    // ----------------------------------------

    if (
      path.startsWith('avatar/') &&
      method === 'GET'
    ) {

      const userId = path.split('/')[1];

      if (!validId(userId)) {
        return response(400, {
          error: 'Ungültige Benutzer-ID'
        });
      }

      const result = await q`
        SELECT
          avatar_data,
          avatar_mime
        FROM kr62_profiles
        WHERE user_id = ${userId}
        LIMIT 1
      `;

      if (
        !result.length ||
        !result[0].avatar_data
      ) {
        return response(404, {
          error: 'Kein Profilbild vorhanden'
        });
      }

      return {
        statusCode: 200,
        headers: {
          'content-type': result[0].avatar_mime,
          'cache-control': 'private, no-store',
          'x-content-type-options': 'nosniff'
        },
        body: result[0].avatar_data,
        isBase64Encoded: true
      };
    }

    // ----------------------------------------
    // PROFIL BEARBEITEN
    // PATCH /v62/profile
    // ----------------------------------------

    if (
      path === 'profile' &&
      method === 'PATCH'
    ) {

      const theme = clean(body.theme, 20);
      const background = clean(body.background, 30);
      const frame = clean(body.frame, 20);
      const accent = clean(body.accent_color, 7);

      const displayName = clean(
        body.display_name,
        60
      );

      const bio = clean(body.bio, 500);

      if (
        !allowedThemes.includes(theme) ||
        !allowedBackgrounds.includes(background) ||
        !allowedFrames.includes(frame) ||
        !colorPattern.test(accent)
      ) {
        return response(400, {
          error: 'Ungültige Design-Einstellungen'
        });
      }

      await q`
        UPDATE kr62_profiles
        SET
          theme = ${theme},
          background = ${background},
          frame = ${frame},
          accent_color = ${accent},
          display_name = ${displayName},
          bio = ${bio},
          updated_at = now()
        WHERE user_id = ${me.id}
      `;

      return response(200, {
        ok: true,
        message: 'Profil aktualisiert'
      });
    }

    // ----------------------------------------
    // MITARBEITERPROFIL ANZEIGEN
    // GET /v62/public-profile/:userId
    // ----------------------------------------

    if (
      path.startsWith('public-profile/') &&
      method === 'GET'
    ) {

      const userId = path.split('/')[1];

      if (!validId(userId)) {
        return response(400, {
          error: 'Ungültige Benutzer-ID'
        });
      }

      const result = await q`
        SELECT
          u.id,
          u.username,
          u.role,
          p.display_name,
          p.bio,
          p.frame,
          (p.avatar_data IS NOT NULL) AS has_avatar
        FROM kr_users u
        LEFT JOIN kr62_profiles p
          ON p.user_id = u.id
        WHERE u.id = ${userId}
          AND u.active = true
          AND u.deleted_at IS NULL
        LIMIT 1
      `;

      if (!result.length) {
        return response(404, {
          error: 'Profil nicht gefunden'
        });
      }

      return response(200, {
        profile: result[0]
      });
    }

    // ----------------------------------------
    // KANZLEIWEITES DESIGN ANZEIGEN
    // GET /v62/design
    // ----------------------------------------

    if (
      path === 'design' &&
      method === 'GET'
    ) {

      const result = await q`
        SELECT
          theme,
          background,
          accent_color,
          updated_at
        FROM kr62_design_settings
        WHERE id = 1
      `;

      return response(200, {
        design: result[0] || null
      });
    }

    // ----------------------------------------
    // KANZLEIWEITES DESIGN ÄNDERN
    // PATCH /v62/design
    // NUR LEITUNG
    // ----------------------------------------

    if (
      path === 'design' &&
      method === 'PATCH'
    ) {

      if (!lead) return forbidden();

      const theme = clean(body.theme, 20);
      const background = clean(body.background, 30);
      const accent = clean(body.accent_color, 7);

      if (
        !allowedThemes.includes(theme) ||
        !allowedBackgrounds.includes(background) ||
        !colorPattern.test(accent)
      ) {
        return response(400, {
          error: 'Ungültiges Kanzlei-Design'
        });
      }

      await q`
        UPDATE kr62_design_settings
        SET
          theme = ${theme},
          background = ${background},
          accent_color = ${accent},
          updated_by = ${me.id},
          updated_at = now()
        WHERE id = 1
      `;

      await audit(
        q,
        me.id,
        null,
        'DESIGN_CHANGED',
        `${theme}, ${background}, ${accent}`
      );

      return response(200, {
        ok: true,
        message: 'Kanzlei-Design gespeichert'
      });
    }

    // ========================================
    // ENDE TEIL 3
    // TEIL 4 WIRD HIER ANGEFÜGT
    // ========================================
  
    // ========================================
    // KLARRECHT ULTIMATE 6.2
    // TEIL 4: AKTENVERWALTUNG
    // ========================================

    // Zusätzliche Datenbanktabellen
    // Keine vorhandenen Fälle werden gelöscht.

    await q`
      CREATE SEQUENCE IF NOT EXISTS kr62_case_number_seq
    `;

    await q`
      CREATE TABLE IF NOT EXISTS kr62_case_folders (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        case_id UUID NOT NULL REFERENCES kr60_cases(id),
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        created_by UUID REFERENCES kr_users(id),
        created_at TIMESTAMPTZ DEFAULT now()
      )
    `;

    await q`
      CREATE TABLE IF NOT EXISTS kr62_evidence (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        case_id UUID NOT NULL REFERENCES kr60_cases(id),
        folder_id UUID REFERENCES kr62_case_folders(id),
        title TEXT NOT NULL,
        evidence_type TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        reference_url TEXT,
        submitted_by UUID REFERENCES kr_users(id),
        created_at TIMESTAMPTZ DEFAULT now()
      )
    `;

    await q`
      CREATE TABLE IF NOT EXISTS kr62_witnesses (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        case_id UUID NOT NULL REFERENCES kr60_cases(id),
        name TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'Zeuge',
        statement TEXT NOT NULL DEFAULT '',
        notes TEXT NOT NULL DEFAULT '',
        created_by UUID REFERENCES kr_users(id),
        created_at TIMESTAMPTZ DEFAULT now()
      )
    `;

    await q`
      CREATE INDEX IF NOT EXISTS kr62_evidence_case_idx
      ON kr62_evidence(case_id)
    `;

    await q`
      CREATE INDEX IF NOT EXISTS kr62_witnesses_case_idx
      ON kr62_witnesses(case_id)
    `;

    await q`
      CREATE INDEX IF NOT EXISTS kr62_events_case_idx
      ON kr62_case_events(case_id)
    `;

    // Die vorhandene Tabelle kr62_case_details
    // erhält einen automatischen Nummernstandard.
    //
    // Nummernformat:
    // KR-2026-000001

    const makeCaseNumber = async () => {
      const result = await q`
        SELECT nextval(
          'kr62_case_number_seq'
        ) AS number
      `;

      return (
        'KR-' +
        new Date().getUTCFullYear() +
        '-' +
        String(result[0].number).padStart(6, '0')
      );
    };

    // Berechtigung für einzelne Akten prüfen
    const getCase = async caseId => {
      if (!validId(caseId)) return null;

      const rows = await q`
        SELECT *
        FROM kr60_cases
        WHERE id = ${caseId}
        LIMIT 1
      `;

      return rows[0] || null;
    };

    const canReadCase = caseRow =>
      !!caseRow && (
        employee ||
        (
          me.role === 'Mandant' &&
          caseRow.client_id === me.id
        )
      );

    const canEditCase = caseRow =>
      !!caseRow && employee;

    const priorities = [
      'Niedrig',
      'Normal',
      'Hoch',
      'Dringend'
    ];

    const evidenceTypes = [
      'Video',
      'Bild',
      'Dokument',
      'Audio',
      'Chatverlauf',
      'Sonstiges'
    ];

    // ----------------------------------------
    // AUTOMATISCHE AKTENNUMMER
    // POST /v62/cases/number
    // ----------------------------------------

    if (
      path === 'cases/number' &&
      method === 'POST'
    ) {
      if (!employee) return forbidden();

      const caseId = body.case_id;
      const caseRow = await getCase(caseId);

      if (!caseRow) {
        return response(404, {
          error: 'Akte nicht gefunden'
        });
      }

      // Detailzeile zunächst ohne Nummer anlegen
      await q`
        INSERT INTO kr62_case_details(case_id)
        VALUES (${caseId})
        ON CONFLICT (case_id) DO NOTHING
      `;

      const existing = await q`
        SELECT case_number
        FROM kr62_case_details
        WHERE case_id = ${caseId}
      `;

      if (existing[0]?.case_number) {
        return response(200, {
          case_number: existing[0].case_number
        });
      }

      const number = await makeCaseNumber();

      const updated = await q`
        UPDATE kr62_case_details
        SET
          case_number = ${number},
          updated_at = now()
        WHERE case_id = ${caseId}
          AND case_number IS NULL
        RETURNING case_number
      `;

      const finalNumber = updated[0]?.case_number ||
        (await q`
          SELECT case_number
          FROM kr62_case_details
          WHERE case_id = ${caseId}
        `)[0]?.case_number;

      return response(200, {
        ok: true,
        case_number: finalNumber
      });
    }

    // ----------------------------------------
    // AKTENLISTE MIT SUCHFUNKTION
    // GET /v62/cases
    // GET /v62/cases?search=Lee
    // ----------------------------------------

    if (
      path === 'cases' &&
      method === 'GET'
    ) {
      const search = clean(
        event.queryStringParameters?.search,
        100
      );

      const term = '%' +
        search.replace(/[%_\\]/g, '\\$&') +
        '%';

      const cases = await q`
        SELECT
          c.id,
          c.client_id,
          c.client_name,
          c.incident,
          c.status,
          c.service_fee,
          c.created_at,
          d.case_number,
          COALESCE(d.priority, 'Normal') AS priority,
          d.assigned_to,
          u.username AS assigned_name
        FROM kr60_cases c
        LEFT JOIN kr62_case_details d
          ON d.case_id = c.id
        LEFT JOIN kr_users u
          ON u.id = d.assigned_to
        WHERE (
          ${employee}
          OR c.client_id = ${me.id}
        )
        AND (
          ${search} = ''
          OR c.client_name ILIKE ${term}
          OR c.incident ILIKE ${term}
          OR d.case_number ILIKE ${term}
        )
        ORDER BY c.created_at DESC
        LIMIT 100
      `;

      return response(200, {
        cases,
        count: cases.length
      });
    }

    // ----------------------------------------
    // EINZELNE AKTE ANZEIGEN
    // GET /v62/cases/:id
    // ----------------------------------------

    if (
      /^cases\/[0-9a-f-]{36}$/i.test(path) &&
      method === 'GET'
    ) {
      const caseId = path.split('/')[1];
      const caseRow = await getCase(caseId);

      if (!caseRow) {
        return response(404, {
          error: 'Akte nicht gefunden'
        });
      }

      if (!canReadCase(caseRow)) {
        return forbidden();
      }

      const details = await q`
        SELECT
          d.*,
          u.username AS assigned_name
        FROM kr62_case_details d
        LEFT JOIN kr_users u
          ON u.id = d.assigned_to
        WHERE d.case_id = ${caseId}
      `;

      const folders = await q`
        SELECT id, name, description, created_at
        FROM kr62_case_folders
        WHERE case_id = ${caseId}
        ORDER BY created_at ASC
      `;

      const events = await q`
        SELECT
          e.id,
          e.event_type,
          e.description,
          e.created_at,
          u.username AS actor_name
        FROM kr62_case_events e
        LEFT JOIN kr_users u
          ON u.id = e.actor_id
        WHERE e.case_id = ${caseId}
        ORDER BY e.created_at DESC
        LIMIT 200
      `;

      return response(200, {
        case: caseRow,
        details: details[0] || null,
        folders,
        events
      });
    }

    // ----------------------------------------
    // ANWALT EINER AKTE ZUWEISEN
    // POST /v62/cases/assign
    // ----------------------------------------

    if (
      path === 'cases/assign' &&
      method === 'POST'
    ) {
      if (!management) return forbidden();

      const caseId = body.case_id;
      const lawyerId = body.user_id;

      const caseRow = await getCase(caseId);

      if (!caseRow) {
        return response(404, {
          error: 'Akte nicht gefunden'
        });
      }

      if (!validId(lawyerId)) {
        return response(400, {
          error: 'Ungültige Mitarbeiter-ID'
        });
      }

      const lawyers = await q`
        SELECT id, username
        FROM kr_users
        WHERE id = ${lawyerId}
          AND role IN (
            'Anwalt',
            'Leitung',
            'Stv. Leitung'
          )
          AND active = true
          AND deleted_at IS NULL
        LIMIT 1
      `;

      if (!lawyers.length) {
        return response(400, {
          error: 'Kein aktiver Anwalt gefunden'
        });
      }

      await q`
        INSERT INTO kr62_case_details (
          case_id,
          assigned_to
        )
        VALUES (
          ${caseId},
          ${lawyerId}
        )
        ON CONFLICT (case_id)
        DO UPDATE SET
          assigned_to = ${lawyerId},
          updated_at = now()
      `;

      await q`
        INSERT INTO kr62_case_events (
          case_id,
          actor_id,
          event_type,
          description
        )
        VALUES (
          ${caseId},
          ${me.id},
          'ANWALT_ZUGEWIESEN',
          ${'Zugewiesen an ' + lawyers[0].username}
        )
      `;

      return response(200, {
        ok: true,
        message: 'Anwalt zugewiesen'
      });
    }

    // ----------------------------------------
    // AKTENPRIORITÄT ÄNDERN
    // POST /v62/cases/priority
    // ----------------------------------------

    if (
      path === 'cases/priority' &&
      method === 'POST'
    ) {
      if (!employee) return forbidden();

      const caseId = body.case_id;
      const priority = clean(body.priority, 30);

      if (!priorities.includes(priority)) {
        return response(400, {
          error: 'Ungültige Priorität'
        });
      }

      const caseRow = await getCase(caseId);

      if (!canEditCase(caseRow)) {
        return forbidden();
      }

      await q`
        INSERT INTO kr62_case_details (
          case_id,
          priority
        )
        VALUES (
          ${caseId},
          ${priority}
        )
        ON CONFLICT (case_id)
        DO UPDATE SET
          priority = ${priority},
          updated_at = now()
      `;

      await q`
        INSERT INTO kr62_case_events (
          case_id,
          actor_id,
          event_type,
          description
        )
        VALUES (
          ${caseId},
          ${me.id},
          'PRIORITY_CHANGED',
          ${'Priorität: ' + priority}
        )
      `;

      return response(200, {
        ok: true,
        priority
      });
    }

    // ----------------------------------------
    // AKTENVERLAUF EINTRAG HINZUFÜGEN
    // POST /v62/cases/event
    // ----------------------------------------

    if (
      path === 'cases/event' &&
      method === 'POST'
    ) {
      if (!employee) return forbidden();

      const caseId = body.case_id;
      const description = clean(
        body.description,
        5000
      );

      if (description.length < 3) {
        return response(400, {
          error: 'Beschreibung zu kurz'
        });
      }

      const caseRow = await getCase(caseId);

      if (!canEditCase(caseRow)) {
        return forbidden();
      }

      const result = await q`
        INSERT INTO kr62_case_events (
          case_id,
          actor_id,
          event_type,
          description
        )
        VALUES (
          ${caseId},
          ${me.id},
          'AKTENNOTIZ',
          ${description}
        )
        RETURNING id, created_at
      `;

      return response(201, {
        ok: true,
        event: result[0]
      });
    }

    // ----------------------------------------
    // MANDANTEN-/AKTENORDNER ERSTELLEN
    // POST /v62/cases/folder
    // ----------------------------------------

    if (
      path === 'cases/folder' &&
      method === 'POST'
    ) {
      if (!employee) return forbidden();

      const caseId = body.case_id;
      const name = clean(body.name, 120);
      const description = clean(
        body.description,
        1000
      );

      if (!name) {
        return response(400, {
          error: 'Ordnername fehlt'
        });
      }

      const caseRow = await getCase(caseId);

      if (!canEditCase(caseRow)) {
        return forbidden();
      }

      const result = await q`
        INSERT INTO kr62_case_folders (
          case_id,
          name,
          description,
          created_by
        )
        VALUES (
          ${caseId},
          ${name},
          ${description},
          ${me.id}
        )
        RETURNING id, name, created_at
      `;

      return response(201, {
        ok: true,
        folder: result[0]
      });
    }

    // ----------------------------------------
    // BEWEISMITTEL HINZUFÜGEN
    // POST /v62/cases/evidence
    // ----------------------------------------

    if (
      path === 'cases/evidence' &&
      method === 'POST'
    ) {
      if (!employee) return forbidden();

      const caseId = body.case_id;
      const title = clean(body.title, 200);
      const type = clean(body.evidence_type, 40);
      const description = clean(
        body.description,
        5000
      );

      const referenceUrl = clean(
        body.reference_url,
        1000
      );

      const folderId = body.folder_id || null;

      if (!title || !evidenceTypes.includes(type)) {
        return response(400, {
          error: 'Titel oder Beweisart ungültig'
        });
      }

      if (
        referenceUrl &&
        !/^https?:\/\/\S+$/i.test(referenceUrl)
      ) {
        return response(400, {
          error: 'Ungültiger Beweislink'
        });
      }

      const caseRow = await getCase(caseId);

      if (!canEditCase(caseRow)) {
        return forbidden();
      }

      if (folderId) {
        if (!validId(folderId)) {
          return response(400, {
            error: 'Ungültige Ordner-ID'
          });
        }

        const folders = await q`
          SELECT id
          FROM kr62_case_folders
          WHERE id = ${folderId}
            AND case_id = ${caseId}
        `;

        if (!folders.length) {
          return response(404, {
            error: 'Ordner gehört nicht zur Akte'
          });
        }
      }

      const result = await q`
        INSERT INTO kr62_evidence (
          case_id,
          folder_id,
          title,
          evidence_type,
          description,
          reference_url,
          submitted_by
        )
        VALUES (
          ${caseId},
          ${folderId},
          ${title},
          ${type},
          ${description},
          ${referenceUrl || null},
          ${me.id}
        )
        RETURNING id, created_at
      `;

      await q`
        INSERT INTO kr62_case_events (
          case_id,
          actor_id,
          event_type,
          description
        )
        VALUES (
          ${caseId},
          ${me.id},
          'BEWEIS_HINZUGEFUEGT',
          ${title}
        )
      `;

      return response(201, {
        ok: true,
        evidence: result[0]
      });
    }

    // ----------------------------------------
    // BEWEISMITTEL ANZEIGEN
    // GET /v62/cases/:id/evidence
    // ----------------------------------------

    if (
      /^cases\/[0-9a-f-]{36}\/evidence$/i.test(path) &&
      method === 'GET'
    ) {
      const caseId = path.split('/')[1];
      const caseRow = await getCase(caseId);

      if (!canReadCase(caseRow)) {
        return forbidden();
      }

      const evidence = await q`
        SELECT
          e.id,
          e.title,
          e.evidence_type,
          e.description,
          e.reference_url,
          e.folder_id,
          e.created_at,
          u.username AS submitted_by_name
        FROM kr62_evidence e
        LEFT JOIN kr_users u
          ON u.id = e.submitted_by
        WHERE e.case_id = ${caseId}
        ORDER BY e.created_at DESC
      `;

      return response(200, {
        evidence
      });
    }

    // ----------------------------------------
    // ZEUGEN HINZUFÜGEN
    // POST /v62/cases/witness
    // ----------------------------------------

    if (
      path === 'cases/witness' &&
      method === 'POST'
    ) {
      if (!employee) return forbidden();

      const caseId = body.case_id;
      const name = clean(body.name, 150);
      const role = clean(body.role, 100) || 'Zeuge';
      const statement = clean(
        body.statement,
        10000
      );
      const notes = clean(body.notes, 3000);

      if (!name) {
        return response(400, {
          error: 'Zeugenname fehlt'
        });
      }

      const caseRow = await getCase(caseId);

      if (!canEditCase(caseRow)) {
        return forbidden();
      }

      const result = await q`
        INSERT INTO kr62_witnesses (
          case_id,
          name,
          role,
          statement,
          notes,
          created_by
        )
        VALUES (
          ${caseId},
          ${name},
          ${role},
          ${statement},
          ${notes},
          ${me.id}
        )
        RETURNING id, created_at
      `;

      await q`
        INSERT INTO kr62_case_events (
          case_id,
          actor_id,
          event_type,
          description
        )
        VALUES (
          ${caseId},
          ${me.id},
          'ZEUGE_HINZUGEFUEGT',
          ${name}
        )
      `;

      return response(201, {
        ok: true,
        witness: result[0]
      });
    }

    // ----------------------------------------
    // ZEUGENLISTE
    // GET /v62/cases/:id/witnesses
    // ----------------------------------------

    if (
      /^cases\/[0-9a-f-]{36}\/witnesses$/i.test(path) &&
      method === 'GET'
    ) {
      const caseId = path.split('/')[1];
      const caseRow = await getCase(caseId);

      // Zeugenaussagen nur für Kanzleimitarbeiter
      if (!employee || !caseRow) {
        return forbidden();
      }

      const witnesses = await q`
        SELECT
          id,
          name,
          role,
          statement,
          notes,
          created_at
        FROM kr62_witnesses
        WHERE case_id = ${caseId}
        ORDER BY created_at ASC
      `;

      return response(200, {
        witnesses
      });
    }

    // ----------------------------------------
    // AKTENSTATISTIK
    // GET /v62/cases/stats
    // ----------------------------------------

    if (
      path === 'cases/stats' &&
      method === 'GET'
    ) {
      if (!employee) return forbidden();

      const stats = await q`
        SELECT
          COUNT(*)::int AS total,
          COUNT(*) FILTER (
            WHERE status = 'Eingereicht'
          )::int AS submitted,
          COUNT(*) FILTER (
            WHERE status = 'In Prüfung'
          )::int AS reviewing,
          COUNT(*) FILTER (
            WHERE status = 'Angenommen'
          )::int AS accepted,
          COUNT(*) FILTER (
            WHERE status = 'Abgeschlossen'
          )::int AS completed
        FROM kr60_cases
      `;

      const urgent = await q`
        SELECT COUNT(*)::int AS total
        FROM kr62_case_details
        WHERE priority = 'Dringend'
      `;

      return response(200, {
        ...stats[0],
        urgent: urgent[0]?.total || 0
      });
    }

    // ========================================
    // ENDE TEIL 4
    // TEIL 5 WIRD HIER ANGEFÜGT
    // ========================================
  
    // ========================================
    // KLARRECHT ULTIMATE 6.2
    // TEIL 5: GERICHT, PERSONAL & FINANZEN
    // ========================================

    const caseStatuses = [
      'Eingereicht', 'In Prüfung', 'Angenommen',
      'Abgelehnt', 'Abgeschlossen'
    ];

    const taskStatuses = [
      'Offen', 'In Bearbeitung', 'Erledigt'
    ];

    const invoiceStatuses = [
      'Offen', 'Teilbezahlt', 'Bezahlt', 'Storniert'
    ];

    const dateValue = value => {
      const d = new Date(value);
      return value && Number.isFinite(d.getTime())
        ? d.toISOString() : null;
    };

    // ----------------------------------------
    // ZUSÄTZLICHE DATENBANKTABELLEN
    // ----------------------------------------

    await q`
      CREATE TABLE IF NOT EXISTS kr62_documents (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        case_id UUID REFERENCES kr60_cases(id),
        title TEXT NOT NULL,
        document_type TEXT NOT NULL,
        content TEXT NOT NULL,
        created_by UUID REFERENCES kr_users(id),
        created_at TIMESTAMPTZ DEFAULT now()
      )
    `;

    await q`
      CREATE TABLE IF NOT EXISTS kr62_verdicts (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        case_id UUID NOT NULL REFERENCES kr60_cases(id),
        hearing_id UUID REFERENCES kr62_hearings(id),
        verdict TEXT NOT NULL,
        reasoning TEXT NOT NULL DEFAULT '',
        decided_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        created_by UUID REFERENCES kr_users(id),
        created_at TIMESTAMPTZ DEFAULT now()
      )
    `;

    await q`
      CREATE TABLE IF NOT EXISTS kr62_rosters (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id UUID NOT NULL REFERENCES kr_users(id),
        starts_at TIMESTAMPTZ NOT NULL,
        ends_at TIMESTAMPTZ NOT NULL,
        notes TEXT NOT NULL DEFAULT '',
        created_by UUID REFERENCES kr_users(id),
        created_at TIMESTAMPTZ DEFAULT now(),
        CHECK (ends_at > starts_at)
      )
    `;

    await q`
      CREATE TABLE IF NOT EXISTS kr62_absences (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id UUID NOT NULL REFERENCES kr_users(id),
        absence_type TEXT NOT NULL,
        starts_on DATE NOT NULL,
        ends_on DATE NOT NULL,
        reason TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'Beantragt',
        reviewed_by UUID REFERENCES kr_users(id),
        reviewed_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ DEFAULT now(),
        CHECK (ends_on >= starts_on)
      )
    `;

    await q`
      CREATE TABLE IF NOT EXISTS kr62_invoices (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        invoice_number TEXT UNIQUE NOT NULL,
        case_id UUID REFERENCES kr60_cases(id),
        client_id UUID NOT NULL REFERENCES kr_users(id),
        amount BIGINT NOT NULL CHECK (amount >= 0),
        paid_amount BIGINT NOT NULL DEFAULT 0
          CHECK (paid_amount >= 0),
        description TEXT NOT NULL,
        due_at TIMESTAMPTZ NOT NULL,
        status TEXT NOT NULL DEFAULT 'Offen',
        created_by UUID REFERENCES kr_users(id),
        created_at TIMESTAMPTZ DEFAULT now(),
        CHECK (paid_amount <= amount)
      )
    `;

    await q`
      CREATE TABLE IF NOT EXISTS kr62_invoice_reminders (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        invoice_id UUID NOT NULL REFERENCES kr62_invoices(id),
        reminder_level INTEGER NOT NULL,
        message TEXT NOT NULL,
        created_by UUID REFERENCES kr_users(id),
        created_at TIMESTAMPTZ DEFAULT now()
      )
    `;

    await q`
      CREATE SEQUENCE IF NOT EXISTS kr62_invoice_seq
    `;

    // ----------------------------------------
    // GERICHTSTERMINE
    // GET /v62/hearings
    // POST /v62/hearings
    // ----------------------------------------

    if (path === 'hearings' && method === 'GET') {
      if (!employee) return forbidden();

      const hearings = await q`
        SELECT h.*, c.client_name
        FROM kr62_hearings h
        LEFT JOIN kr60_cases c ON c.id = h.case_id
        ORDER BY h.starts_at ASC
        LIMIT 200
      `;

      return response(200, { hearings });
    }

    if (path === 'hearings' && method === 'POST') {
      if (!employee) return forbidden();

      const title = clean(body.title, 200);
      const judge = clean(body.judge_name, 120);
      const location = clean(body.location, 200);
      const startsAt = dateValue(body.starts_at);
      const caseId = body.case_id || null;

      if (!title || !startsAt) {
        return response(400, {
          error: 'Titel oder gültiger Termin fehlt'
        });
      }

      if (caseId && !(await getCase(caseId))) {
        return response(404, {
          error: 'Akte nicht gefunden'
        });
      }

      const rows = await q`
        INSERT INTO kr62_hearings (
          case_id, title, judge_name, location,
          starts_at, created_by
        )
        VALUES (
          ${caseId}, ${title}, ${judge}, ${location},
          ${startsAt}, ${me.id}
        )
        RETURNING *
      `;

      return response(201, {
        ok: true, hearing: rows[0]
      });
    }

    // ----------------------------------------
    // VORLADUNG ALS DOKUMENT ERSTELLEN
    // POST /v62/documents/summons
    // ----------------------------------------

    if (
      path === 'documents/summons' &&
      method === 'POST'
    ) {
      if (!employee) return forbidden();

      const caseId = body.case_id;
      const hearingId = body.hearing_id;
      const recipient = clean(body.recipient, 150);

      const caseRow = await getCase(caseId);

      if (!caseRow || !recipient || !validId(hearingId)) {
        return response(400, {
          error: 'Akte, Termin oder Empfänger ungültig'
        });
      }

      const hearings = await q`
        SELECT *
        FROM kr62_hearings
        WHERE id = ${hearingId}
          AND case_id = ${caseId}
        LIMIT 1
      `;

      if (!hearings.length) {
        return response(404, {
          error: 'Gerichtstermin nicht gefunden'
        });
      }

      const h = hearings[0];

      const content = [
        'ANWALTSKANZLEI KLARRECHT',
        'VORLADUNG – RP-DOKUMENT',
        '',
        'Empfänger: ' + recipient,
        'Mandant: ' + caseRow.client_name,
        'Anlass: ' + h.title,
        'Termin: ' + new Date(h.starts_at)
          .toLocaleString('de-DE', {
            timeZone: 'Europe/Berlin'
          }),
        'Ort: ' + (h.location || 'Nicht angegeben'),
        'Richter: ' + (h.judge_name || 'Nicht angegeben'),
        '',
        'Bitte erscheinen Sie zum angegebenen Termin.',
        '',
        'Anwaltskanzlei Klarrecht'
      ].join('\n');

      const rows = await q`
        INSERT INTO kr62_documents (
          case_id, title, document_type,
          content, created_by
        )
        VALUES (
          ${caseId},
          ${'Vorladung – ' + recipient},
          'Vorladung',
          ${content},
          ${me.id}
        )
        RETURNING id, title, created_at
      `;

      return response(201, {
        ok: true,
        document: rows[0],
        content
      });
    }

    // ----------------------------------------
    // DOKUMENTE
    // GET /v62/documents?case_id=...
    // POST /v62/documents
    // ----------------------------------------

    if (path === 'documents' && method === 'GET') {
      if (!employee) return forbidden();

      const caseId =
        event.queryStringParameters?.case_id || null;

      if (caseId && !(await getCase(caseId))) {
        return response(404, {
          error: 'Akte nicht gefunden'
        });
      }

      const documents = await q`
        SELECT id, case_id, title, document_type,
               created_by, created_at
        FROM kr62_documents
        WHERE (${caseId}::uuid IS NULL OR case_id = ${caseId})
        ORDER BY created_at DESC
        LIMIT 200
      `;

      return response(200, { documents });
    }

    if (path === 'documents' && method === 'POST') {
      if (!employee) return forbidden();

      const caseId = body.case_id || null;
      const title = clean(body.title, 200);
      const type = clean(body.document_type, 80);
      const content = clean(body.content, 50000);

      if (!title || !type || !content) {
        return response(400, {
          error: 'Dokumentdaten unvollständig'
        });
      }

      if (caseId && !(await getCase(caseId))) {
        return response(404, {
          error: 'Akte nicht gefunden'
        });
      }

      const rows = await q`
        INSERT INTO kr62_documents (
          case_id, title, document_type,
          content, created_by
        )
        VALUES (
          ${caseId}, ${title}, ${type},
          ${content}, ${me.id}
        )
        RETURNING id, title, created_at
      `;

      return response(201, {
        ok: true, document: rows[0]
      });
    }

    // ----------------------------------------
    // DOKUMENT ANZEIGEN
    // GET /v62/documents/:id
    // ----------------------------------------

    if (
      /^documents\/[0-9a-f-]{36}$/i.test(path) &&
      method === 'GET'
    ) {
      if (!employee) return forbidden();

      const docId = path.split('/')[1];

      const rows = await q`
        SELECT *
        FROM kr62_documents
        WHERE id = ${docId}
        LIMIT 1
      `;

      if (!rows.length) {
        return response(404, {
          error: 'Dokument nicht gefunden'
        });
      }

      return response(200, {
        document: rows[0]
      });
    }

    // ----------------------------------------
    // URTEILE
    // GET /v62/verdicts
    // POST /v62/verdicts
    // ----------------------------------------

    if (path === 'verdicts' && method === 'GET') {
      if (!employee) return forbidden();

      const verdicts = await q`
        SELECT v.*, c.client_name
        FROM kr62_verdicts v
        JOIN kr60_cases c ON c.id = v.case_id
        ORDER BY v.decided_at DESC
        LIMIT 200
      `;

      return response(200, { verdicts });
    }

    if (path === 'verdicts' && method === 'POST') {
      if (!management) return forbidden();

      const caseId = body.case_id;
      const verdict = clean(body.verdict, 5000);
      const reasoning = clean(body.reasoning, 10000);
      const hearingId = body.hearing_id || null;

      if (!(await getCase(caseId)) || !verdict) {
        return response(400, {
          error: 'Akte oder Urteil ungültig'
        });
      }

      if (hearingId) {
        if (!validId(hearingId)) {
          return response(400, {
            error: 'Ungültige Termin-ID'
          });
        }

        const matches = await q`
          SELECT id FROM kr62_hearings
          WHERE id = ${hearingId}
            AND case_id = ${caseId}
        `;

        if (!matches.length) {
          return response(400, {
            error: 'Termin gehört nicht zur Akte'
          });
        }
      }

      const rows = await q`
        INSERT INTO kr62_verdicts (
          case_id, hearing_id, verdict,
          reasoning, created_by
        )
        VALUES (
          ${caseId}, ${hearingId},
          ${verdict}, ${reasoning}, ${me.id}
        )
        RETURNING *
      `;

      return response(201, {
        ok: true, verdict: rows[0]
      });
    }

    // ----------------------------------------
    // MITARBEITERAUFGABEN
    // GET /v62/tasks
    // POST /v62/tasks
    // PATCH /v62/tasks/:id
    // ----------------------------------------

    if (path === 'tasks' && method === 'GET') {
      if (!employee) return forbidden();

      const tasks = await q`
        SELECT t.*, u.username AS assigned_name
        FROM kr62_tasks t
        LEFT JOIN kr_users u ON u.id = t.assigned_to
        WHERE (
          ${management}
          OR t.assigned_to = ${me.id}
          OR t.created_by = ${me.id}
        )
        ORDER BY t.due_at ASC NULLS LAST
        LIMIT 200
      `;

      return response(200, { tasks });
    }

    if (path === 'tasks' && method === 'POST') {
      if (!employee) return forbidden();

      const title = clean(body.title, 200);
      const description = clean(body.description, 5000);
      const assignee = body.assigned_to || me.id;
      const dueAt = body.due_at
        ? dateValue(body.due_at) : null;
      const priority = clean(body.priority, 30) || 'Normal';

      if (
        !title ||
        !validId(assignee) ||
        (body.due_at && !dueAt) ||
        !priorities.includes(priority)
      ) {
        return response(400, {
          error: 'Ungültige Aufgabenangaben'
        });
      }

      if (!management && assignee !== me.id) {
        return forbidden();
      }

      const users = await q`
        SELECT id FROM kr_users
        WHERE id = ${assignee}
          AND role IN (
            'Leitung', 'Stv. Leitung',
            'Bürokraft', 'Anwalt'
          )
          AND active = true
          AND deleted_at IS NULL
      `;

      if (!users.length) {
        return response(400, {
          error: 'Mitarbeiter nicht verfügbar'
        });
      }

      const rows = await q`
        INSERT INTO kr62_tasks (
          title, description, assigned_to,
          created_by, due_at, priority
        )
        VALUES (
          ${title}, ${description}, ${assignee},
          ${me.id}, ${dueAt}, ${priority}
        )
        RETURNING *
      `;

      return response(201, {
        ok: true, task: rows[0]
      });
    }

    if (
      /^tasks\/[0-9a-f-]{36}$/i.test(path) &&
      method === 'PATCH'
    ) {
      if (!employee) return forbidden();

      const taskId = path.split('/')[1];
      const status = clean(body.status, 40);

      if (!taskStatuses.includes(status)) {
        return response(400, {
          error: 'Ungültiger Aufgabenstatus'
        });
      }

      const rows = await q`
        UPDATE kr62_tasks
        SET status = ${status}
        WHERE id = ${taskId}
          AND (
            ${management}
            OR assigned_to = ${me.id}
            OR created_by = ${me.id}
          )
        RETURNING id, status
      `;

      if (!rows.length) {
        return response(404, {
          error: 'Aufgabe nicht gefunden'
        });
      }

      return response(200, {
        ok: true, task: rows[0]
      });
    }

    // ----------------------------------------
    // DIENSTPLAN
    // GET /v62/roster
    // POST /v62/roster
    // ----------------------------------------

    if (path === 'roster' && method === 'GET') {
      if (!employee) return forbidden();

      const roster = await q`
        SELECT r.*, u.username
        FROM kr62_rosters r
        JOIN kr_users u ON u.id = r.user_id
        WHERE ${management} OR r.user_id = ${me.id}
        ORDER BY r.starts_at ASC
        LIMIT 200
      `;

      return response(200, { roster });
    }

    if (path === 'roster' && method === 'POST') {
      if (!management) return forbidden();

      const userId = body.user_id;
      const startsAt = dateValue(body.starts_at);
      const endsAt = dateValue(body.ends_at);
      const notes = clean(body.notes, 2000);

      if (
        !validId(userId) ||
        !startsAt ||
        !endsAt ||
        endsAt <= startsAt
      ) {
        return response(400, {
          error: 'Ungültige Dienstzeiten'
        });
      }

      const staffRows = await q`
        SELECT id FROM kr_users
        WHERE id = ${userId}
          AND role IN (
            'Leitung', 'Stv. Leitung',
            'Bürokraft', 'Anwalt'
          )
          AND active = true
          AND deleted_at IS NULL
      `;

      if (!staffRows.length) {
        return response(400, {
          error: 'Mitarbeiter nicht gefunden'
        });
      }

      const rows = await q`
        INSERT INTO kr62_rosters (
          user_id, starts_at, ends_at,
          notes, created_by
        )
        VALUES (
          ${userId}, ${startsAt}, ${endsAt},
          ${notes}, ${me.id}
        )
        RETURNING *
      `;

      return response(201, {
        ok: true, roster: rows[0]
      });
    }

    // ----------------------------------------
    // URLAUB / ABWESENHEIT BEANTRAGEN
    // GET /v62/absences
    // POST /v62/absences
    // PATCH /v62/absences/:id
    // ----------------------------------------

    if (path === 'absences' && method === 'GET') {
      if (!employee) return forbidden();

      const absences = await q`
        SELECT a.*, u.username
        FROM kr62_absences a
        JOIN kr_users u ON u.id = a.user_id
        WHERE ${management} OR a.user_id = ${me.id}
        ORDER BY a.created_at DESC
        LIMIT 200
      `;

      return response(200, { absences });
    }

    if (path === 'absences' && method === 'POST') {
      if (!employee) return forbidden();

      const type = clean(body.absence_type, 50);
      const start = clean(body.starts_on, 10);
      const end = clean(body.ends_on, 10);
      const reason = clean(body.reason, 2000);

      if (
        !['Urlaub', 'Krankheit', 'Sonstiges'].includes(type) ||
        !/^\d{4}-\d{2}-\d{2}$/.test(start) ||
        !/^\d{4}-\d{2}-\d{2}$/.test(end) ||
        !dateValue(start) ||
        !dateValue(end) ||
        end < start
      ) {
        return response(400, {
          error: 'Ungültige Abwesenheitsdaten'
        });
      }

      const rows = await q`
        INSERT INTO kr62_absences (
          user_id, absence_type,
          starts_on, ends_on, reason
        )
        VALUES (
          ${me.id}, ${type},
          ${start}, ${end}, ${reason}
        )
        RETURNING *
      `;

      return response(201, {
        ok: true, absence: rows[0]
      });
    }

    if (
      /^absences\/[0-9a-f-]{36}$/i.test(path) &&
      method === 'PATCH'
    ) {
      if (!management) return forbidden();

      const absenceId = path.split('/')[1];
      const status = clean(body.status, 30);

      if (!['Genehmigt', 'Abgelehnt'].includes(status)) {
        return response(400, {
          error: 'Ungültige Entscheidung'
        });
      }

      const rows = await q`
        UPDATE kr62_absences
        SET
          status = ${status},
          reviewed_by = ${me.id},
          reviewed_at = now()
        WHERE id = ${absenceId}
          AND status = 'Beantragt'
          AND user_id <> ${me.id}
        RETURNING *
      `;

      if (!rows.length) {
        return response(409, {
          error: 'Antrag nicht verfügbar'
        });
      }

      return response(200, {
        ok: true, absence: rows[0]
      });
    }

    // ----------------------------------------
    // RECHNUNGEN ERSTELLEN
    // GET /v62/invoices
    // POST /v62/invoices
    // ----------------------------------------

    if (path === 'invoices' && method === 'GET') {
      if (!employee && me.role !== 'Mandant') {
        return forbidden();
      }

      const invoices = await q`
        SELECT
          id, invoice_number, case_id,
          client_id, amount, paid_amount,
          description, due_at, status, created_at
        FROM kr62_invoices
        WHERE ${management}
           OR (
             ${employee}
             AND created_by = ${me.id}
           )
           OR client_id = ${me.id}
        ORDER BY created_at DESC
        LIMIT 200
      `;

      return response(200, { invoices });
    }

    if (path === 'invoices' && method === 'POST') {
      if (!management) return forbidden();

      const clientId = body.client_id;
      const caseId = body.case_id || null;
      const amount = Number(body.amount);
      const description = clean(body.description, 3000);
      const dueAt = dateValue(body.due_at);

      if (
        !validId(clientId) ||
        !Number.isSafeInteger(amount) ||
        amount < 0 ||
        amount > 100000000 ||
        !description ||
        !dueAt
      ) {
        return response(400, {
          error: 'Ungültige Rechnungsangaben'
        });
      }

    // ========================================
    // KLARRECHT ULTIMATE 6.2
    // TEIL 4: AKTENVERWALTUNG
    // ========================================

    // Zusätzliche Datenbanktabellen
    // Keine vorhandenen Fälle werden gelöscht.

    await q`
      CREATE SEQUENCE IF NOT EXISTS kr62_case_number_seq
    `;

    await q`
      CREATE TABLE IF NOT EXISTS kr62_case_folders (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        case_id UUID NOT NULL REFERENCES kr60_cases(id),
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        created_by UUID REFERENCES kr_users(id),
        created_at TIMESTAMPTZ DEFAULT now()
      )
    `;

    await q`
      CREATE TABLE IF NOT EXISTS kr62_evidence (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        case_id UUID NOT NULL REFERENCES kr60_cases(id),
        folder_id UUID REFERENCES kr62_case_folders(id),
        title TEXT NOT NULL,
        evidence_type TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        reference_url TEXT,
        submitted_by UUID REFERENCES kr_users(id),
        created_at TIMESTAMPTZ DEFAULT now()
      )
    `;

    await q`
      CREATE TABLE IF NOT EXISTS kr62_witnesses (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        case_id UUID NOT NULL REFERENCES kr60_cases(id),
        name TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'Zeuge',
        statement TEXT NOT NULL DEFAULT '',
        notes TEXT NOT NULL DEFAULT '',
        created_by UUID REFERENCES kr_users(id),
        created_at TIMESTAMPTZ DEFAULT now()
      )
    `;

    await q`
      CREATE INDEX IF NOT EXISTS kr62_evidence_case_idx
      ON kr62_evidence(case_id)
    `;

    await q`
      CREATE INDEX IF NOT EXISTS kr62_witnesses_case_idx
      ON kr62_witnesses(case_id)
    `;

    await q`
      CREATE INDEX IF NOT EXISTS kr62_events_case_idx
      ON kr62_case_events(case_id)
    `;

    // Die vorhandene Tabelle kr62_case_details
    // erhält einen automatischen Nummernstandard.
    //
    // Nummernformat:
    // KR-2026-000001

    const makeCaseNumber = async () => {
      const result = await q`
        SELECT nextval(
          'kr62_case_number_seq'
        ) AS number
      `;

      return (
        'KR-' +
        new Date().getUTCFullYear() +
        '-' +
        String(result[0].number).padStart(6, '0')
      );
    };

    // Berechtigung für einzelne Akten prüfen
    const getCase = async caseId => {
      if (!validId(caseId)) return null;

      const rows = await q`
        SELECT *
        FROM kr60_cases
        WHERE id = ${caseId}
        LIMIT 1
      `;

      return rows[0] || null;
    };

    const canReadCase = caseRow =>
      !!caseRow && (
        employee ||
        (
          me.role === 'Mandant' &&
          caseRow.client_id === me.id
        )
      );

    const canEditCase = caseRow =>
      !!caseRow && employee;

    const priorities = [
      'Niedrig',
      'Normal',
      'Hoch',
      'Dringend'
    ];

    const evidenceTypes = [
      'Video',
      'Bild',
      'Dokument',
      'Audio',
      'Chatverlauf',
      'Sonstiges'
    ];

    // ----------------------------------------
    // AUTOMATISCHE AKTENNUMMER
    // POST /v62/cases/number
    // ----------------------------------------

    if (
      path === 'cases/number' &&
      method === 'POST'
    ) {
      if (!employee) return forbidden();

      const caseId = body.case_id;
      const caseRow = await getCase(caseId);

      if (!caseRow) {
        return response(404, {
          error: 'Akte nicht gefunden'
        });
      }

      // Detailzeile zunächst ohne Nummer anlegen
      await q`
        INSERT INTO kr62_case_details(case_id)
        VALUES (${caseId})
        ON CONFLICT (case_id) DO NOTHING
      `;

      const existing = await q`
        SELECT case_number
        FROM kr62_case_details
        WHERE case_id = ${caseId}
      `;

      if (existing[0]?.case_number) {
        return response(200, {
          case_number: existing[0].case_number
        });
      }

      const number = await makeCaseNumber();

      const updated = await q`
        UPDATE kr62_case_details
        SET
          case_number = ${number},
          updated_at = now()
        WHERE case_id = ${caseId}
          AND case_number IS NULL
        RETURNING case_number
      `;

      const finalNumber = updated[0]?.case_number ||
        (await q`
          SELECT case_number
          FROM kr62_case_details
          WHERE case_id = ${caseId}
        `)[0]?.case_number;

      return response(200, {
        ok: true,
        case_number: finalNumber
      });
    }

    // ----------------------------------------
    // AKTENLISTE MIT SUCHFUNKTION
    // GET /v62/cases
    // GET /v62/cases?search=Lee
    // ----------------------------------------

    if (
      path === 'cases' &&
      method === 'GET'
    ) {
      const search = clean(
        event.queryStringParameters?.search,
        100
      );

      const term = '%' +
        search.replace(/[%_\\]/g, '\\$&') +
        '%';

      const cases = await q`
        SELECT
          c.id,
          c.client_id,
          c.client_name,
          c.incident,
          c.status,
          c.service_fee,
          c.created_at,
          d.case_number,
          COALESCE(d.priority, 'Normal') AS priority,
          d.assigned_to,
          u.username AS assigned_name
        FROM kr60_cases c
        LEFT JOIN kr62_case_details d
          ON d.case_id = c.id
        LEFT JOIN kr_users u
          ON u.id = d.assigned_to
        WHERE (
          ${employee}
          OR c.client_id = ${me.id}
        )
        AND (
          ${search} = ''
          OR c.client_name ILIKE ${term}
          OR c.incident ILIKE ${term}
          OR d.case_number ILIKE ${term}
        )
        ORDER BY c.created_at DESC
        LIMIT 100
      `;

      return response(200, {
        cases,
        count: cases.length
      });
    }

    // ----------------------------------------
    // EINZELNE AKTE ANZEIGEN
    // GET /v62/cases/:id
    // ----------------------------------------

    if (
      /^cases\/[0-9a-f-]{36}$/i.test(path) &&
      method === 'GET'
    ) {
      const caseId = path.split('/')[1];
      const caseRow = await getCase(caseId);

      if (!caseRow) {
        return response(404, {
          error: 'Akte nicht gefunden'
        });
      }

      if (!canReadCase(caseRow)) {
        return forbidden();
      }

      const details = await q`
        SELECT
          d.*,
          u.username AS assigned_name
        FROM kr62_case_details d
        LEFT JOIN kr_users u
          ON u.id = d.assigned_to
        WHERE d.case_id = ${caseId}
      `;

      const folders = await q`
        SELECT id, name, description, created_at
        FROM kr62_case_folders
        WHERE case_id = ${caseId}
        ORDER BY created_at ASC
      `;

      const events = await q`
        SELECT
          e.id,
          e.event_type,
          e.description,
          e.created_at,
          u.username AS actor_name
        FROM kr62_case_events e
        LEFT JOIN kr_users u
          ON u.id = e.actor_id
        WHERE e.case_id = ${caseId}
        ORDER BY e.created_at DESC
        LIMIT 200
      `;

      return response(200, {
        case: caseRow,
        details: details[0] || null,
        folders,
        events
      });
    }

    // ----------------------------------------
    // ANWALT EINER AKTE ZUWEISEN
    // POST /v62/cases/assign
    // ----------------------------------------

    if (
      path === 'cases/assign' &&
      method === 'POST'
    ) {
      if (!management) return forbidden();

      const caseId = body.case_id;
      const lawyerId = body.user_id;

      const caseRow = await getCase(caseId);

      if (!caseRow) {
        return response(404, {
          error: 'Akte nicht gefunden'
        });
      }

      if (!validId(lawyerId)) {
        return response(400, {
          error: 'Ungültige Mitarbeiter-ID'
        });
      }

      const lawyers = await q`
        SELECT id, username
        FROM kr_users
        WHERE id = ${lawyerId}
          AND role IN (
            'Anwalt',
            'Leitung',
            'Stv. Leitung'
          )
          AND active = true
          AND deleted_at IS NULL
        LIMIT 1
      `;

      if (!lawyers.length) {
        return response(400, {
          error: 'Kein aktiver Anwalt gefunden'
        });
      }

      await q`
        INSERT INTO kr62_case_details (
          case_id,
          assigned_to
        )
        VALUES (
          ${caseId},
          ${lawyerId}
        )
        ON CONFLICT (case_id)
        DO UPDATE SET
          assigned_to = ${lawyerId},
          updated_at = now()
      `;

      await q`
        INSERT INTO kr62_case_events (
          case_id,
          actor_id,
          event_type,
          description
        )
        VALUES (
          ${caseId},
          ${me.id},
          'ANWALT_ZUGEWIESEN',
          ${'Zugewiesen an ' + lawyers[0].username}
        )
      `;

      return response(200, {
        ok: true,
        message: 'Anwalt zugewiesen'
      });
    }

    // ----------------------------------------
    // AKTENPRIORITÄT ÄNDERN
    // POST /v62/cases/priority
    // ----------------------------------------

    if (
      path === 'cases/priority' &&
      method === 'POST'
    ) {
      if (!employee) return forbidden();

      const caseId = body.case_id;
      const priority = clean(body.priority, 30);

      if (!priorities.includes(priority)) {
        return response(400, {
          error: 'Ungültige Priorität'
        });
      }

      const caseRow = await getCase(caseId);

      if (!canEditCase(caseRow)) {
        return forbidden();
      }

      await q`
        INSERT INTO kr62_case_details (
          case_id,
          priority
        )
        VALUES (
          ${caseId},
          ${priority}
        )
        ON CONFLICT (case_id)
        DO UPDATE SET
          priority = ${priority},
          updated_at = now()
      `;

      await q`
        INSERT INTO kr62_case_events (
          case_id,
          actor_id,
          event_type,
          description
        )
        VALUES (
          ${caseId},
          ${me.id},
          'PRIORITY_CHANGED',
          ${'Priorität: ' + priority}
        )
      `;

      return response(200, {
        ok: true,
        priority
      });
    }

    // ----------------------------------------
    // AKTENVERLAUF EINTRAG HINZUFÜGEN
    // POST /v62/cases/event
    // ----------------------------------------

    if (
      path === 'cases/event' &&
      method === 'POST'
    ) {
      if (!employee) return forbidden();

      const caseId = body.case_id;
      const description = clean(
        body.description,
        5000
      );

      if (description.length < 3) {
        return response(400, {
          error: 'Beschreibung zu kurz'
        });
      }

      const caseRow = await getCase(caseId);

      if (!canEditCase(caseRow)) {
        return forbidden();
      }

      const result = await q`
        INSERT INTO kr62_case_events (
          case_id,
          actor_id,
          event_type,
          description
        )
        VALUES (
          ${caseId},
          ${me.id},
          'AKTENNOTIZ',
          ${description}
        )
        RETURNING id, created_at
      `;

      return response(201, {
        ok: true,
        event: result[0]
      });
    }

    // ----------------------------------------
    // MANDANTEN-/AKTENORDNER ERSTELLEN
    // POST /v62/cases/folder
    // ----------------------------------------

    if (
      path === 'cases/folder' &&
      method === 'POST'
    ) {
      if (!employee) return forbidden();

      const caseId = body.case_id;
      const name = clean(body.name, 120);
      const description = clean(
        body.description,
        1000
      );

      if (!name) {
        return response(400, {
          error: 'Ordnername fehlt'
        });
      }

      const caseRow = await getCase(caseId);

      if (!canEditCase(caseRow)) {
        return forbidden();
      }

      const result = await q`
        INSERT INTO kr62_case_folders (
          case_id,
          name,
          description,
          created_by
        )
        VALUES (
          ${caseId},
          ${name},
          ${description},
          ${me.id}
        )
        RETURNING id, name, created_at
      `;

      return response(201, {
        ok: true,
        folder: result[0]
      });
    }

    // ----------------------------------------
    // BEWEISMITTEL HINZUFÜGEN
    // POST /v62/cases/evidence
    // ----------------------------------------

    if (
      path === 'cases/evidence' &&
      method === 'POST'
    ) {
      if (!employee) return forbidden();

      const caseId = body.case_id;
      const title = clean(body.title, 200);
      const type = clean(body.evidence_type, 40);
      const description = clean(
        body.description,
        5000
      );

      const referenceUrl = clean(
        body.reference_url,
        1000
      );

      const folderId = body.folder_id || null;

      if (!title || !evidenceTypes.includes(type)) {
        return response(400, {
          error: 'Titel oder Beweisart ungültig'
        });
      }

      if (
        referenceUrl &&
        !/^https?:\/\/\S+$/i.test(referenceUrl)
      ) {
        return response(400, {
          error: 'Ungültiger Beweislink'
        });
      }

      const caseRow = await getCase(caseId);

      if (!canEditCase(caseRow)) {
        return forbidden();
      }

      if (folderId) {
        if (!validId(folderId)) {
          return response(400, {
            error: 'Ungültige Ordner-ID'
          });
        }

        const folders = await q`
          SELECT id
          FROM kr62_case_folders
          WHERE id = ${folderId}
            AND case_id = ${caseId}
        `;

        if (!folders.length) {
          return response(404, {
            error: 'Ordner gehört nicht zur Akte'
          });
        }
      }

      const result = await q`
        INSERT INTO kr62_evidence (
          case_id,
          folder_id,
          title,
          evidence_type,
          description,
          reference_url,
          submitted_by
        )
        VALUES (
          ${caseId},
          ${folderId},
          ${title},
          ${type},
          ${description},
          ${referenceUrl || null},
          ${me.id}
        )
        RETURNING id, created_at
      `;

      await q`
        INSERT INTO kr62_case_events (
          case_id,
          actor_id,
          event_type,
          description
        )
        VALUES (
          ${caseId},
          ${me.id},
          'BEWEIS_HINZUGEFUEGT',
          ${title}
        )
      `;

      return response(201, {
        ok: true,
        evidence: result[0]
      });
    }

    // ----------------------------------------
    // BEWEISMITTEL ANZEIGEN
    // GET /v62/cases/:id/evidence
    // ----------------------------------------

    if (
      /^cases\/[0-9a-f-]{36}\/evidence$/i.test(path) &&
      method === 'GET'
    ) {
      const caseId = path.split('/')[1];
      const caseRow = await getCase(caseId);

      if (!canReadCase(caseRow)) {
        return forbidden();
      }

      const evidence = await q`
        SELECT
          e.id,
          e.title,
          e.evidence_type,
          e.description,
          e.reference_url,
          e.folder_id,
          e.created_at,
          u.username AS submitted_by_name
        FROM kr62_evidence e
        LEFT JOIN kr_users u
          ON u.id = e.submitted_by
        WHERE e.case_id = ${caseId}
        ORDER BY e.created_at DESC
      `;

      return response(200, {
        evidence
      });
    }

    // ----------------------------------------
    // ZEUGEN HINZUFÜGEN
    // POST /v62/cases/witness
    // ----------------------------------------

    if (
      path === 'cases/witness' &&
      method === 'POST'
    ) {
      if (!employee) return forbidden();

      const caseId = body.case_id;
      const name = clean(body.name, 150);
      const role = clean(body.role, 100) || 'Zeuge';
      const statement = clean(
        body.statement,
        10000
      );
      const notes = clean(body.notes, 3000);

      if (!name) {
        return response(400, {
          error: 'Zeugenname fehlt'
        });
      }

      const caseRow = await getCase(caseId);

      if (!canEditCase(caseRow)) {
        return forbidden();
      }

      const result = await q`
        INSERT INTO kr62_witnesses (
          case_id,
          name,
          role,
          statement,
          notes,
          created_by
        )
        VALUES (
          ${caseId},
          ${name},
          ${role},
          ${statement},
          ${notes},
          ${me.id}
        )
        RETURNING id, created_at
      `;

      await q`
        INSERT INTO kr62_case_events (
          case_id,
          actor_id,
          event_type,
          description
        )
        VALUES (
          ${caseId},
          ${me.id},
          'ZEUGE_HINZUGEFUEGT',
          ${name}
        )
      `;

      return response(201, {
        ok: true,
        witness: result[0]
      });
    }

    // ----------------------------------------
    // ZEUGENLISTE
    // GET /v62/cases/:id/witnesses
    // ----------------------------------------

    if (
      /^cases\/[0-9a-f-]{36}\/witnesses$/i.test(path) &&
      method === 'GET'
    ) {
      const caseId = path.split('/')[1];
      const caseRow = await getCase(caseId);

      // Zeugenaussagen nur für Kanzleimitarbeiter
      if (!employee || !caseRow) {
        return forbidden();
      }

      const witnesses = await q`
        SELECT
          id,
          name,
          role,
          statement,
          notes,
          created_at
        FROM kr62_witnesses
        WHERE case_id = ${caseId}
        ORDER BY created_at ASC
      `;

      return response(200, {
        witnesses
      });
    }

    // ----------------------------------------
    // AKTENSTATISTIK
    // GET /v62/cases/stats
    // ----------------------------------------

    if (
      path === 'cases/stats' &&
      method === 'GET'
    ) {
      if (!employee) return forbidden();

      const stats = await q`
        SELECT
          COUNT(*)::int AS total,
          COUNT(*) FILTER (
            WHERE status = 'Eingereicht'
          )::int AS submitted,
          COUNT(*) FILTER (
            WHERE status = 'In Prüfung'
          )::int AS reviewing,
          COUNT(*) FILTER (
            WHERE status = 'Angenommen'
          )::int AS accepted,
          COUNT(*) FILTER (
            WHERE status = 'Abgeschlossen'
          )::int AS completed
        FROM kr60_cases
      `;

      const urgent = await q`
        SELECT COUNT(*)::int AS total
        FROM kr62_case_details
        WHERE priority = 'Dringend'
      `;

      return response(200, {
        ...stats[0],
        urgent: urgent[0]?.total || 0
      });
    }

    // ========================================
    // ENDE TEIL 4
    // TEIL 5 WIRD HIER ANGEFÜGT
    // ========================================
        
    // ========================================
    // KLARRECHT ULTIMATE 6.2
    // TEIL 5: GERICHT, PERSONAL & FINANZEN
    // ========================================

    const caseStatuses = [
      'Eingereicht', 'In Prüfung', 'Angenommen',
      'Abgelehnt', 'Abgeschlossen'
    ];

    const taskStatuses = [
      'Offen', 'In Bearbeitung', 'Erledigt'
    ];

    const invoiceStatuses = [
      'Offen', 'Teilbezahlt', 'Bezahlt', 'Storniert'
    ];

    const dateValue = value => {
      const d = new Date(value);
      return value && Number.isFinite(d.getTime())
        ? d.toISOString() : null;
    };

    // ----------------------------------------
    // ZUSÄTZLICHE DATENBANKTABELLEN
    // ----------------------------------------

    await q`
      CREATE TABLE IF NOT EXISTS kr62_documents (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        case_id UUID REFERENCES kr60_cases(id),
        title TEXT NOT NULL,
        document_type TEXT NOT NULL,
        content TEXT NOT NULL,
        created_by UUID REFERENCES kr_users(id),
        created_at TIMESTAMPTZ DEFAULT now()
      )
    `;

    await q`
      CREATE TABLE IF NOT EXISTS kr62_verdicts (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        case_id UUID NOT NULL REFERENCES kr60_cases(id),
        hearing_id UUID REFERENCES kr62_hearings(id),
        verdict TEXT NOT NULL,
        reasoning TEXT NOT NULL DEFAULT '',
        decided_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        created_by UUID REFERENCES kr_users(id),
        created_at TIMESTAMPTZ DEFAULT now()
      )
    `;

    await q`
      CREATE TABLE IF NOT EXISTS kr62_rosters (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id UUID NOT NULL REFERENCES kr_users(id),
        starts_at TIMESTAMPTZ NOT NULL,
        ends_at TIMESTAMPTZ NOT NULL,
        notes TEXT NOT NULL DEFAULT '',
        created_by UUID REFERENCES kr_users(id),
        created_at TIMESTAMPTZ DEFAULT now(),
        CHECK (ends_at > starts_at)
      )
    `;

    await q`
      CREATE TABLE IF NOT EXISTS kr62_absences (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id UUID NOT NULL REFERENCES kr_users(id),
        absence_type TEXT NOT NULL,
        starts_on DATE NOT NULL,
        ends_on DATE NOT NULL,
        reason TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'Beantragt',
        reviewed_by UUID REFERENCES kr_users(id),
        reviewed_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ DEFAULT now(),
        CHECK (ends_on >= starts_on)
      )
    `;

    await q`
      CREATE TABLE IF NOT EXISTS kr62_invoices (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        invoice_number TEXT UNIQUE NOT NULL,
        case_id UUID REFERENCES kr60_cases(id),
        client_id UUID NOT NULL REFERENCES kr_users(id),
        amount BIGINT NOT NULL CHECK (amount >= 0),
        paid_amount BIGINT NOT NULL DEFAULT 0
          CHECK (paid_amount >= 0),
        description TEXT NOT NULL,
        due_at TIMESTAMPTZ NOT NULL,
        status TEXT NOT NULL DEFAULT 'Offen',
        created_by UUID REFERENCES kr_users(id),
        created_at TIMESTAMPTZ DEFAULT now(),
        CHECK (paid_amount <= amount)
      )
    `;

    await q`
      CREATE TABLE IF NOT EXISTS kr62_invoice_reminders (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        invoice_id UUID NOT NULL REFERENCES kr62_invoices(id),
        reminder_level INTEGER NOT NULL,
        message TEXT NOT NULL,
        created_by UUID REFERENCES kr_users(id),
        created_at TIMESTAMPTZ DEFAULT now()
      )
    `;

    await q`
      CREATE SEQUENCE IF NOT EXISTS kr62_invoice_seq
    `;

    // ----------------------------------------
    // GERICHTSTERMINE
    // GET /v62/hearings
    // POST /v62/hearings
    // ----------------------------------------

    if (path === 'hearings' && method === 'GET') {
      if (!employee) return forbidden();

      const hearings = await q`
        SELECT h.*, c.client_name
        FROM kr62_hearings h
        LEFT JOIN kr60_cases c ON c.id = h.case_id
        ORDER BY h.starts_at ASC
        LIMIT 200
      `;

      return response(200, { hearings });
    }

    if (path === 'hearings' && method === 'POST') {
      if (!employee) return forbidden();

      const title = clean(body.title, 200);
      const judge = clean(body.judge_name, 120);
      const location = clean(body.location, 200);
      const startsAt = dateValue(body.starts_at);
      const caseId = body.case_id || null;

      if (!title || !startsAt) {
        return response(400, {
          error: 'Titel oder gültiger Termin fehlt'
        });
      }

      if (caseId && !(await getCase(caseId))) {
        return response(404, {
          error: 'Akte nicht gefunden'
        });
      }

      const rows = await q`
        INSERT INTO kr62_hearings (
          case_id, title, judge_name, location,
          starts_at, created_by
        )
        VALUES (
          ${caseId}, ${title}, ${judge}, ${location},
          ${startsAt}, ${me.id}
        )
        RETURNING *
      `;

      return response(201, {
        ok: true, hearing: rows[0]
      });
    }

    // ----------------------------------------
    // VORLADUNG ALS DOKUMENT ERSTELLEN
    // POST /v62/documents/summons
    // ----------------------------------------

    if (
      path === 'documents/summons' &&
      method === 'POST'
    ) {
      if (!employee) return forbidden();

      const caseId = body.case_id;
      const hearingId = body.hearing_id;
      const recipient = clean(body.recipient, 150);

      const caseRow = await getCase(caseId);

      if (!caseRow || !recipient || !validId(hearingId)) {
        return response(400, {
          error: 'Akte, Termin oder Empfänger ungültig'
        });
      }

      const hearings = await q`
        SELECT *
        FROM kr62_hearings
        WHERE id = ${hearingId}
          AND case_id = ${caseId}
        LIMIT 1
      `;

      if (!hearings.length) {
        return response(404, {
          error: 'Gerichtstermin nicht gefunden'
        });
      }

      const h = hearings[0];

      const content = [
        'ANWALTSKANZLEI KLARRECHT',
        'VORLADUNG – RP-DOKUMENT',
        '',
        'Empfänger: ' + recipient,
        'Mandant: ' + caseRow.client_name,
        'Anlass: ' + h.title,
        'Termin: ' + new Date(h.starts_at)
          .toLocaleString('de-DE', {
            timeZone: 'Europe/Berlin'
          }),
        'Ort: ' + (h.location || 'Nicht angegeben'),
        'Richter: ' + (h.judge_name || 'Nicht angegeben'),
        '',
        'Bitte erscheinen Sie zum angegebenen Termin.',
        '',
        'Anwaltskanzlei Klarrecht'
      ].join('\n');

      const rows = await q`
        INSERT INTO kr62_documents (
          case_id, title, document_type,
          content, created_by
        )
        VALUES (
          ${caseId},
          ${'Vorladung – ' + recipient},
          'Vorladung',
          ${content},
          ${me.id}
        )
        RETURNING id, title, created_at
      `;

      return response(201, {
        ok: true,
        document: rows[0],
        content
      });
    }

    // ----------------------------------------
    // DOKUMENTE
    // GET /v62/documents?case_id=...
    // POST /v62/documents
    // ----------------------------------------

    if (path === 'documents' && method === 'GET') {
      if (!employee) return forbidden();

      const caseId =
        event.queryStringParameters?.case_id || null;

      if (caseId && !(await getCase(caseId))) {
        return response(404, {
          error: 'Akte nicht gefunden'
        });
      }

      const documents = await q`
        SELECT id, case_id, title, document_type,
               created_by, created_at
        FROM kr62_documents
        WHERE (${caseId}::uuid IS NULL OR case_id = ${caseId})
        ORDER BY created_at DESC
        LIMIT 200
      `;

      return response(200, { documents });
    }

    if (path === 'documents' && method === 'POST') {
      if (!employee) return forbidden();

      const caseId = body.case_id || null;
      const title = clean(body.title, 200);
      const type = clean(body.document_type, 80);
      const content = clean(body.content, 50000);

      if (!title || !type || !content) {
        return response(400, {
          error: 'Dokumentdaten unvollständig'
        });
      }

      if (caseId && !(await getCase(caseId))) {
        return response(404, {
          error: 'Akte nicht gefunden'
        });
      }

      const rows = await q`
        INSERT INTO kr62_documents (
          case_id, title, document_type,
          content, created_by
        )
        VALUES (
          ${caseId}, ${title}, ${type},
          ${content}, ${me.id}
        )
        RETURNING id, title, created_at
      `;

      return response(201, {
        ok: true, document: rows[0]
      });
    }

    // ----------------------------------------
    // DOKUMENT ANZEIGEN
    // GET /v62/documents/:id
    // ----------------------------------------

    if (
      /^documents\/[0-9a-f-]{36}$/i.test(path) &&
      method === 'GET'
    ) {
      if (!employee) return forbidden();

      const docId = path.split('/')[1];

      const rows = await q`
        SELECT *
        FROM kr62_documents
        WHERE id = ${docId}
        LIMIT 1
      `;

      if (!rows.length) {
        return response(404, {
          error: 'Dokument nicht gefunden'
        });
      }

      return response(200, {
        document: rows[0]
      });
    }

    // ----------------------------------------
    // URTEILE
    // GET /v62/verdicts
    // POST /v62/verdicts
    // ----------------------------------------

    if (path === 'verdicts' && method === 'GET') {
      if (!employee) return forbidden();

      const verdicts = await q`
        SELECT v.*, c.client_name
        FROM kr62_verdicts v
        JOIN kr60_cases c ON c.id = v.case_id
        ORDER BY v.decided_at DESC
        LIMIT 200
      `;

      return response(200, { verdicts });
    }

    if (path === 'verdicts' && method === 'POST') {
      if (!management) return forbidden();

      const caseId = body.case_id;
      const verdict = clean(body.verdict, 5000);
      const reasoning = clean(body.reasoning, 10000);
      const hearingId = body.hearing_id || null;

      if (!(await getCase(caseId)) || !verdict) {
        return response(400, {
          error: 'Akte oder Urteil ungültig'
        });
      }

      if (hearingId) {
        if (!validId(hearingId)) {
          return response(400, {
            error: 'Ungültige Termin-ID'
          });
        }

        const matches = await q`
          SELECT id FROM kr62_hearings
          WHERE id = ${hearingId}
            AND case_id = ${caseId}
        `;

        if (!matches.length) {
          return response(400, {
            error: 'Termin gehört nicht zur Akte'
          });
        }
      }

      const rows = await q`
        INSERT INTO kr62_verdicts (
          case_id, hearing_id, verdict,
          reasoning, created_by
        )
        VALUES (
          ${caseId}, ${hearingId},
          ${verdict}, ${reasoning}, ${me.id}
        )
        RETURNING *
      `;

      return response(201, {
        ok: true, verdict: rows[0]
      });
    }

    // ----------------------------------------
    // MITARBEITERAUFGABEN
    // GET /v62/tasks
    // POST /v62/tasks
    // PATCH /v62/tasks/:id
    // ----------------------------------------

    if (path === 'tasks' && method === 'GET') {
      if (!employee) return forbidden();

      const tasks = await q`
        SELECT t.*, u.username AS assigned_name
        FROM kr62_tasks t
        LEFT JOIN kr_users u ON u.id = t.assigned_to
        WHERE (
          ${management}
          OR t.assigned_to = ${me.id}
          OR t.created_by = ${me.id}
        )
        ORDER BY t.due_at ASC NULLS LAST
        LIMIT 200
      `;

      return response(200, { tasks });
    }

    if (path === 'tasks' && method === 'POST') {
      if (!employee) return forbidden();

      const title = clean(body.title, 200);
      const description = clean(body.description, 5000);
      const assignee = body.assigned_to || me.id;
      const dueAt = body.due_at
        ? dateValue(body.due_at) : null;
      const priority = clean(body.priority, 30) || 'Normal';

      if (
        !title ||
        !validId(assignee) ||
        (body.due_at && !dueAt) ||
        !priorities.includes(priority)
      ) {
        return response(400, {
          error: 'Ungültige Aufgabenangaben'
        });
      }

      if (!management && assignee !== me.id) {
        return forbidden();
      }

      const users = await q`
        SELECT id FROM kr_users
        WHERE id = ${assignee}
          AND role IN (
            'Leitung', 'Stv. Leitung',
            'Bürokraft', 'Anwalt'
          )
          AND active = true
          AND deleted_at IS NULL
      `;

      if (!users.length) {
        return response(400, {
          error: 'Mitarbeiter nicht verfügbar'
        });
      }

      const rows = await q`
        INSERT INTO kr62_tasks (
          title, description, assigned_to,
          created_by, due_at, priority
        )
        VALUES (
          ${title}, ${description}, ${assignee},
          ${me.id}, ${dueAt}, ${priority}
        )
        RETURNING *
      `;

      return response(201, {
        ok: true, task: rows[0]
      });
    }

    if (
      /^tasks\/[0-9a-f-]{36}$/i.test(path) &&
      method === 'PATCH'
    ) {
      if (!employee) return forbidden();

      const taskId = path.split('/')[1];
      const status = clean(body.status, 40);

      if (!taskStatuses.includes(status)) {
        return response(400, {
          error: 'Ungültiger Aufgabenstatus'
        });
      }

      const rows = await q`
        UPDATE kr62_tasks
        SET status = ${status}
        WHERE id = ${taskId}
          AND (
            ${management}
            OR assigned_to = ${me.id}
            OR created_by = ${me.id}
          )
        RETURNING id, status
      `;

      if (!rows.length) {
        return response(404, {
          error: 'Aufgabe nicht gefunden'
        });
      }

      return response(200, {
        ok: true, task: rows[0]
      });
    }

    // ----------------------------------------
    // DIENSTPLAN
    // GET /v62/roster
    // POST /v62/roster
    // ----------------------------------------

    if (path === 'roster' && method === 'GET') {
      if (!employee) return forbidden();

      const roster = await q`
        SELECT r.*, u.username
        FROM kr62_rosters r
        JOIN kr_users u ON u.id = r.user_id
        WHERE ${management} OR r.user_id = ${me.id}
        ORDER BY r.starts_at ASC
        LIMIT 200
      `;

      return response(200, { roster });
    }

    if (path === 'roster' && method === 'POST') {
      if (!management) return forbidden();

      const userId = body.user_id;
      const startsAt = dateValue(body.starts_at);
      const endsAt = dateValue(body.ends_at);
      const notes = clean(body.notes, 2000);

      if (
        !validId(userId) ||
        !startsAt ||
        !endsAt ||
        endsAt <= startsAt
      ) {
        return response(400, {
          error: 'Ungültige Dienstzeiten'
        });
      }

      const staffRows = await q`
        SELECT id FROM kr_users
        WHERE id = ${userId}
          AND role IN (
            'Leitung', 'Stv. Leitung',
            'Bürokraft', 'Anwalt'
          )
          AND active = true
          AND deleted_at IS NULL
      `;

      if (!staffRows.length) {
        return response(400, {
          error: 'Mitarbeiter nicht gefunden'
        });
      }

      const rows = await q`
        INSERT INTO kr62_rosters (
          user_id, starts_at, ends_at,
          notes, created_by
        )
        VALUES (
          ${userId}, ${startsAt}, ${endsAt},
          ${notes}, ${me.id}
        )
        RETURNING *
      `;

      return response(201, {
        ok: true, roster: rows[0]
      });
    }

    // ----------------------------------------
    // URLAUB / ABWESENHEIT BEANTRAGEN
    // GET /v62/absences
    // POST /v62/absences
    // PATCH /v62/absences/:id
    // ----------------------------------------

    if (path === 'absences' && method === 'GET') {
      if (!employee) return forbidden();

      const absences = await q`
        SELECT a.*, u.username
        FROM kr62_absences a
        JOIN kr_users u ON u.id = a.user_id
        WHERE ${management} OR a.user_id = ${me.id}
        ORDER BY a.created_at DESC
        LIMIT 200
      `;

      return response(200, { absences });
    }

    if (path === 'absences' && method === 'POST') {
      if (!employee) return forbidden();

      const type = clean(body.absence_type, 50);
      const start = clean(body.starts_on, 10);
      const end = clean(body.ends_on, 10);
      const reason = clean(body.reason, 2000);

      if (
        !['Urlaub', 'Krankheit', 'Sonstiges'].includes(type) ||
        !/^\d{4}-\d{2}-\d{2}$/.test(start) ||
        !/^\d{4}-\d{2}-\d{2}$/.test(end) ||
        !dateValue(start) ||
        !dateValue(end) ||
        end < start
      ) {
        return response(400, {
          error: 'Ungültige Abwesenheitsdaten'
        });
      }

      const rows = await q`
        INSERT INTO kr62_absences (
          user_id, absence_type,
          starts_on, ends_on, reason
        )
        VALUES (
          ${me.id}, ${type},
          ${start}, ${end}, ${reason}
        )
        RETURNING *
      `;

      return response(201, {
        ok: true, absence: rows[0]
      });
    }

    if (
      /^absences\/[0-9a-f-]{36}$/i.test(path) &&
      method === 'PATCH'
    ) {
      if (!management) return forbidden();

      const absenceId = path.split('/')[1];
      const status = clean(body.status, 30);

      if (!['Genehmigt', 'Abgelehnt'].includes(status)) {
        return response(400, {
          error: 'Ungültige Entscheidung'
        });
      }

      const rows = await q`
        UPDATE kr62_absences
        SET
          status = ${status},
          reviewed_by = ${me.id},
          reviewed_at = now()
        WHERE id = ${absenceId}
          AND status = 'Beantragt'
          AND user_id <> ${me.id}
        RETURNING *
      `;

      if (!rows.length) {
        return response(409, {
          error: 'Antrag nicht verfügbar'
        });
      }

      return response(200, {
        ok: true, absence: rows[0]
      });
    }

    // ----------------------------------------
    // RECHNUNGEN ERSTELLEN
    // GET /v62/invoices
    // POST /v62/invoices
    // ----------------------------------------

    if (path === 'invoices' && method === 'GET') {
      if (!employee && me.role !== 'Mandant') {
        return forbidden();
      }

      const invoices = await q`
        SELECT
          id, invoice_number, case_id,
          client_id, amount, paid_amount,
          description, due_at, status, created_at
        FROM kr62_invoices
        WHERE ${management}
           OR (
             ${employee}
             AND created_by = ${me.id}
           )
           OR client_id = ${me.id}
        ORDER BY created_at DESC
        LIMIT 200
      `;

      return response(200, { invoices });
    }

    if (path === 'invoices' && method === 'POST') {
      if (!management) return forbidden();

      const clientId = body.client_id;
      const caseId = body.case_id || null;
      const amount = Number(body.amount);
      const description = clean(body.description, 3000);
      const dueAt = dateValue(body.due_at);

      if (
        !validId(clientId) ||
        !Number.isSafeInteger(amount) ||
        amount < 0 ||
        amount > 100000000 ||
        !description ||
        !dueAt
      ) {
        return response(400, {
          error: 'Ungültige Rechnungsangaben'
        });
      }

      
    // ========================================
    // KLARRECHT ULTIMATE 6.2
    // TEIL 6: SICHERHEIT & ABSCHLUSS
    // ========================================

    // ----------------------------------------
    // SICHERHEITSPROTOKOLL
    // GET /v62/security/audit
    // ----------------------------------------

    if (
      path === 'security/audit' &&
      method === 'GET'
    ) {
      if (!lead) return forbidden();

      const entries = await q`
        SELECT
          a.id,
          a.action,
          a.details,
          a.created_at,
          actor.username AS actor_name,
          target.username AS target_name
        FROM kr62_audit a
        LEFT JOIN kr_users actor
          ON actor.id = a.actor_id
        LEFT JOIN kr_users target
          ON target.id = a.target_id
        ORDER BY a.created_at DESC
        LIMIT 200
      `;

      return response(200, {
        audit: entries
      });
    }

    // ----------------------------------------
    // BERECHTIGUNGEN
    // GET /v62/permissions/:userId
    // ----------------------------------------

    const permissionNames = [
      'cases.read',
      'cases.write',
      'cases.assign',
      'documents.create',
      'hearings.manage',
      'tasks.manage',
      'finance.read',
      'finance.manage',
      'personnel.read'
    ];

    if (
      /^permissions\/[0-9a-f-]{36}$/i.test(path) &&
      method === 'GET'
    ) {
      if (!management) return forbidden();

      const userId = path.split('/')[1];

      const target = await getTarget(userId);

      if (!target) {
        return response(404, {
          error: 'Benutzer nicht gefunden'
        });
      }

      if (target.role === 'Leitung' && !lead) {
        return forbidden();
      }

      const permissions = await q`
        SELECT permission, enabled
        FROM kr62_permissions
        WHERE user_id = ${userId}
        ORDER BY permission
      `;

      return response(200, {
        user_id: userId,
        permissions
      });
    }

    // ----------------------------------------
    // BERECHTIGUNG SPEICHERN
    // POST /v62/permissions
    // NUR LEITUNG
    // ----------------------------------------

    if (
      path === 'permissions' &&
      method === 'POST'
    ) {
      if (!lead) return forbidden();

      const userId = body.user_id;
      const permission = clean(body.permission, 80);
      const enabled = body.enabled;

      if (
        !validId(userId) ||
        !permissionNames.includes(permission) ||
        typeof enabled !== 'boolean'
      ) {
        return response(400, {
          error: 'Ungültige Berechtigungsdaten'
        });
      }

      const target = await getTarget(userId);

      if (!target || target.role === 'Leitung') {
        return forbidden();
      }

      await q`
        INSERT INTO kr62_permissions (
          user_id,
          permission,
          enabled
        )
        VALUES (
          ${userId},
          ${permission},
          ${enabled}
        )
        ON CONFLICT (user_id, permission)
        DO UPDATE SET
          enabled = ${enabled}
      `;

      await audit(
        q,
        me.id,
        userId,
        'PERMISSION_CHANGED',
        `${permission}: ${enabled}`
      );

      return response(200, {
        ok: true,
        message: 'Berechtigung gespeichert'
      });
    }

    // ----------------------------------------
    // PAPIERKORB
    // GET /v62/trash
    // ----------------------------------------

    if (
      path === 'trash' &&
      method === 'GET'
    ) {
      if (!management) return forbidden();

      const trash = await q`
        SELECT
          t.id,
          t.object_type,
          t.object_id,
          t.deleted_at,
          t.restored_at,
          u.username AS deleted_by_name
        FROM kr62_trash t
        LEFT JOIN kr_users u
          ON u.id = t.deleted_by
        WHERE t.restored_at IS NULL
        ORDER BY t.deleted_at DESC
        LIMIT 200
      `;

      return response(200, {
        trash
      });
    }

    // ----------------------------------------
    // BENACHRICHTIGUNGEN ANZEIGEN
    // GET /v62/notifications
    // ----------------------------------------

    if (
      path === 'notifications' &&
      method === 'GET'
    ) {
      const notifications = await q`
        SELECT
          id,
          message,
          created_at,
          read
        FROM kr60_notifications
        WHERE user_id = ${me.id}
        ORDER BY created_at DESC
        LIMIT 100
      `;

      return response(200, {
        notifications
      });
    }

    // ----------------------------------------
    // BENACHRICHTIGUNG ALS GELESEN MARKIEREN
    // POST /v62/notifications/read
    // ----------------------------------------

    if (
      path === 'notifications/read' &&
      method === 'POST'
    ) {
      const notificationId = body.id;

      if (!validId(notificationId)) {
        return response(400, {
          error: 'Ungültige Benachrichtigungs-ID'
        });
      }

      const rows = await q`
        UPDATE kr60_notifications
        SET read = true
        WHERE id = ${notificationId}
          AND user_id = ${me.id}
        RETURNING id
      `;

      if (!rows.length) {
        return response(404, {
          error: 'Benachrichtigung nicht gefunden'
        });
      }

      return response(200, {
        ok: true
      });
    }

    // ----------------------------------------
    // INTERNE BENACHRICHTIGUNG SENDEN
    // POST /v62/notifications/send
    // ----------------------------------------

    if (
      path === 'notifications/send' &&
      method === 'POST'
    ) {
      if (!management) return forbidden();

      const userId = body.user_id;
      const message = clean(body.message, 1000);

      if (!validId(userId) || !message) {
        return response(400, {
          error: 'Empfänger oder Nachricht fehlt'
        });
      }

      const target = await getTarget(userId);

      if (
        !target ||
        !target.active ||
        target.deleted_at
      ) {
        return response(404, {
          error: 'Empfänger nicht verfügbar'
        });
      }

      await q`
        INSERT INTO kr60_notifications (
          user_id,
          message
        )
        VALUES (
          ${userId},
          ${message}
        )
      `;

      return response(201, {
        ok: true,
        message: 'Benachrichtigung erstellt'
      });
    }

    // ----------------------------------------
    // KI-ASSISTENT: ANFRAGENPROTOKOLL
    // ----------------------------------------

    await q`
      CREATE TABLE IF NOT EXISTS kr62_ai_requests (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id UUID NOT NULL REFERENCES kr_users(id),
        question TEXT NOT NULL,
        answer TEXT NOT NULL,
        created_at TIMESTAMPTZ DEFAULT now()
      )
    `;

    // ----------------------------------------
    // FALLASSISTENT – LOKALE ENTWURFSFUNKTION
    // POST /v62/ai/analyze
    //
    // Keine externe KI-Anbindung.
    // ----------------------------------------

    if (
      path === 'ai/analyze' &&
      method === 'POST'
    ) {
      if (!employee) return forbidden();

      const question = clean(body.question, 5000);
      const caseId = body.case_id || null;

      if (question.length < 10) {
        return response(400, {
          error: 'Bitte den Sachverhalt genauer beschreiben'
        });
      }

      if (caseId && !(await getCase(caseId))) {
        return response(404, {
          error: 'Akte nicht gefunden'
        });
      }

      const answer = [
        'KLARRECHT – FALLPRÜFUNG (ENTWURF)',
        '',
        'Sachverhalt:',
        question,
        '',
        'Empfohlene Bearbeitungsschritte:',
        '1. Beteiligte Personen feststellen.',
        '2. Zeit und Ort des Vorfalls erfassen.',
        '3. Beweismittel sichern und zuordnen.',
        '4. Zeugen und Aussagen dokumentieren.',
        '5. Mögliche Rechtsgrundlagen prüfen.',
        '6. Fehlende Informationen ergänzen.',
        '7. Akte durch einen zuständigen Anwalt prüfen.',
        '',
        'Hinweis: Dies ist eine feste Vorlage,',
        'keine automatische juristische KI-Analyse.'
      ].join('\n');

      const rows = await q`
        INSERT INTO kr62_ai_requests (
          user_id,
          question,
          answer
        )
        VALUES (
          ${me.id},
          ${question},
          ${answer}
        )
        RETURNING id, created_at
      `;

      return response(200, {
        ok: true,
        analysis_id: rows[0].id,
        answer,
        ai_enabled: false
      });
    }

    // ----------------------------------------
    // SYSTEMSTATUS
    // GET /v62/status
    // ----------------------------------------

    if (
      path === 'status' &&
      method === 'GET'
    ) {
      return response(200, {
        application: 'Klarrecht Ultimate',
        version: '6.2',
        authenticated: true,
        user: {
          id: me.id,
          username: me.username,
          role: me.role
        },
        modules: [
          'Benutzerverwaltung',
          'Personalverwaltung',
          'Profile',
          'Aktenverwaltung',
          'Gericht',
          'Aufgaben',
          'Dienstplanung',
          'Rechnungen',
          'Benachrichtigungen'
        ],
        ai_enabled: false
      });
    }

    // ----------------------------------------
    // UNBEKANNTER ENDPUNKT
    // ----------------------------------------

    return response(404, {
      error: 'API-Endpunkt nicht gefunden',
      path
    });

  } catch (error) {
    console.error(
      'Klarrecht 6.2 API-Fehler:',
      error?.message || 'Unbekannter Fehler'
    );

    return response(500, {
      error: 'Interner Serverfehler'
    });
  }
};

// ========================================
// ENDE KLARRECHT ULTIMATE 6.2
// ========================================
  
      
