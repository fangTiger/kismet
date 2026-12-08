import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { ImageResponse } from 'next/og';
import type { ReactNode } from 'react';

let font: Promise<ArrayBuffer> | undefined;

function cardFont() {
  font ??= readFile(
    join(process.cwd(), 'src/server/social/assets/NotoSansSC-Regular.ttf.gz'),
  ).then((buffer) => Uint8Array.from(gunzipSync(buffer)).buffer);
  return font;
}

export function CardStat({ label, value }: { label: string; value: string }) {
  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        width: '32%',
        gap: 8,
        paddingRight: 20,
      }}
    >
      <div style={{ fontSize: 20, color: '#a0b9da' }}>{label}</div>
      <div style={{ fontSize: 40, color: '#f4f8ff', lineHeight: 1.1 }}>
        {value}
      </div>
    </div>
  );
}

export async function socialCard({
  label,
  title,
  hero,
  footer,
  children,
}: {
  label: string;
  title: string;
  hero?: string;
  footer: string;
  children: ReactNode;
}) {
  return new ImageResponse(
    <div
      style={{
        display: 'flex',
        position: 'relative',
        width: '100%',
        height: '100%',
        flexDirection: 'column',
        padding: '45px 62px 38px',
        fontFamily: 'Noto Sans SC',
        color: '#eff6ff',
        backgroundImage:
          'linear-gradient(135deg, #142b4e 0%, #0b1629 60%, #0b1729 100%)',
        border: '2px solid #2d4c75',
      }}
    >
      <div
        style={{
          display: 'flex',
          position: 'absolute',
          right: -136,
          top: -288,
          width: 570,
          height: 570,
          border: '1px solid #2f517d',
          borderRadius: 90,
          transform: 'rotate(36deg)',
        }}
      />
      <div
        style={{
          display: 'flex',
          position: 'absolute',
          right: -96,
          top: -225,
          width: 505,
          height: 505,
          border: '1px solid #2f517d',
          borderRadius: 90,
          transform: 'rotate(36deg)',
        }}
      />
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          paddingBottom: 21,
          borderBottom: '1px solid #304761',
        }}
      >
        <div
          style={{
            display: 'flex',
            gap: 14,
            alignItems: 'center',
            fontSize: 32,
          }}
        >
          <div
            style={{
              display: 'flex',
              gap: 4,
              justifyContent: 'center',
              alignItems: 'center',
              width: 41,
              height: 40,
              borderRadius: 10,
              background: '#295fcc',
            }}
          >
            {[12, 21, 29].map((height) => (
              <div
                key={height}
                style={{
                  width: 5,
                  height,
                  borderRadius: 2,
                  background: '#f4f8ff',
                }}
              />
            ))}
          </div>
          Kismet
        </div>
        <div style={{ display: 'flex', color: '#9bbef1', fontSize: 23 }}>
          {label}
        </div>
      </div>
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'center',
          flex: 1,
          gap: 7,
        }}
      >
        <div
          style={{
            fontSize: hero ? 37 : 55,
            lineHeight: 1.2,
            maxWidth: 1040,
            color: hero ? '#bdcfe9' : '#f4f8ff',
            lineClamp: 2,
            overflow: 'hidden',
            wordBreak: 'break-word',
          }}
        >
          {title}
        </div>
        {hero && (
          <div
            style={{
              fontSize: hero.length > 20 ? 62 : 93,
              lineHeight: 1.08,
              color: '#86b7ff',
              letterSpacing: -2,
            }}
          >
            {hero}
          </div>
        )}
      </div>
      <div
        style={{
          display: 'flex',
          width: '100%',
          justifyContent: 'space-between',
          padding: '24px 0 26px',
          borderTop: '1px solid #304761',
          borderBottom: '1px solid #304761',
        }}
      >
        {children}
      </div>
      <div
        style={{
          display: 'flex',
          paddingTop: 20,
          fontSize: 20,
          color: '#a0b9da',
        }}
      >
        {footer}
      </div>
    </div>,
    {
      width: 1200,
      height: 630,
      fonts: [
        {
          name: 'Noto Sans SC',
          data: await cardFont(),
          weight: 400,
          style: 'normal',
        },
      ],
      headers: {
        'Cache-Control':
          'public, max-age=60, s-maxage=120, stale-while-revalidate=300',
      },
    },
  );
}
