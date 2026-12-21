import { NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { requireUser } from '@/lib/auth/current-user';

export async function GET(req: Request) {
  const guard = await requireUser(['admin']);
  if (!guard.ok) return guard.response;
  const { user } = guard;

  const registers = await prisma.lessonRegister.findMany({
    where: {
      schoolId: user.schoolId,
      isLocked: true,
    },
    include: {
      slot: {
        select: {
          learningArea: { select: { name: true } },
          stream: { select: { grade: { select: { name: true } }, name: true } },
          period: { select: { name: true } },
        },
      },
    },
    orderBy: { date: 'desc' },
    take: 50, // Limit to most recent 50 for performance
  });

  return NextResponse.json({ registers });
}