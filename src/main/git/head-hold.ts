import { AppError } from './app-error'
import { classifyFailure } from './classify'
import type { GitRunner } from './exec'
import type { Repo } from './repo'
import type { RepoState } from './state'

/**
 * Retiene HEAD y su rama con los bloqueos del propio Git, después de comprobar que son los que vio el usuario.
 * Mientras está puesto, ningún cliente puede confirmar, mover la rama ni cambiar de rama. Si Trama muere, la entrada
 * de Git se cierra y los bloqueos desaparecen con él.
 */
export async function holdHead(runner: GitRunner, repo: Repo, state: RepoState, noHooks: string): Promise<() => Promise<void>> {
  const zero = '0'.repeat(repo.objectFormat === 'sha256' ? 64 : 40)
  const git = runner.dialog({
    cwd: repo.root, args: ['update-ref', '--stdin'], stdin: `start\nverify HEAD ${state.status.oid ?? zero}\nprepare\n`,
    // Es una comprobación, no un cambio de referencias: el hook reference-transaction no tiene que enterarse.
    env: { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.hooksPath', GIT_CONFIG_VALUE_0: noHooks }
  })
  let released: Promise<unknown> | null = null
  const release = async (): Promise<void> => { await (released ??= git.close()) }
  if (!(await git.until('prepare: ok'))) {
    const { code, stderr } = await git.close()
    const now = await runner.run({ cwd: repo.root, args: ['rev-parse', '--quiet', '--verify', 'HEAD'], quiet: true })
    if ((now.code === 0 ? now.stdout.toString('latin1').trim() : null) !== state.status.oid) throw moved()
    const error = classifyFailure({ code: code ?? 1, stderr }, 'Git no ha podido comprobar la rama. No se ha confirmado nada.')
    throw /lock/i.test(stderr) ? new AppError('INDEX_LOCKED', 'Otro proceso de Git está cambiando la rama. No se ha confirmado nada; espera a que termine y repite.', { detail: stderr.trim() }) : error
  }
  try {
    // El OID puede coincidir y la rama no. Con el bloqueo puesto, esta lectura ya no puede cambiar.
    const ref = await runner.run({ cwd: repo.root, args: ['symbolic-ref', '--quiet', 'HEAD'], quiet: true })
    if (ref.stdout.toString('utf8').replace(/\n$/, '') !== `refs/heads/${state.status.branch}`) throw moved()
  } catch (error) {
    await release()
    throw error
  }
  return release
}

const moved = (): AppError => new AppError('STALE_STATE', 'La rama ha cambiado mientras confirmabas. No se ha creado ningún commit; revisa el estado y repite.')
