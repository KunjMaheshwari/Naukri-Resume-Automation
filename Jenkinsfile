pipeline {
    agent any

    // Automatic scheduling has been migrated to GitHub Actions
    // (.github/workflows/naukri-resume-update.yml) so updates run even when the MacBook is shut down.
    // Jenkinsfile is retained for optional manual builds only.
    // triggers {
    //     cron('TZ=Asia/Kolkata\n0 7,12,18 * * *')
    // }

    options {
        disableConcurrentBuilds()
        timeout(time: 10, unit: 'MINUTES')
        timestamps()
        buildDiscarder(logRotator(numToKeepStr: '30', artifactNumToKeepStr: '15'))
    }

    environment {
        PATH = "/opt/homebrew/bin:/usr/local/bin:${env.PATH}"
        TZ = 'Asia/Kolkata'
        HEADLESS = 'true'
        AUTO_LOGIN_ON_EXPIRE = 'false'
        ALLOW_MANUAL_INTERVENTION = 'false'
        PUPPETEER_SKIP_DOWNLOAD = 'true'

        // Stable local paths outside Jenkins workspace (NEVER wiped during builds)
        BROWSER_PROFILE_DIR = '/Users/kunjmaheshwari/Desktop/Naukri-Resume-Automation/browser-profile'
        DATA_DIR = '/Users/kunjmaheshwari/Desktop/Naukri-Resume-Automation/data'
        LOCK_FILE = '/Users/kunjmaheshwari/Desktop/Naukri-Resume-Automation/data/automation.lock'
        HISTORY_FILE = '/Users/kunjmaheshwari/Desktop/Naukri-Resume-Automation/data/execution-history.jsonl'

        // Per-build artifacts inside Jenkins workspace
        LOGS_DIR = "${WORKSPACE}/logs"
        SCREENSHOTS_DIR = "${WORKSPACE}/screenshots"
    }

    stages {
        stage('Environment & Profile Check') {
            steps {
                sh '''
                    set -euo pipefail
                    echo "Running as user: $(whoami)"
                    echo "Node.js version: $(node -v)"
                    echo "npm version: $(npm -v)"
                    echo "Timezone: $(date)"

                    # Clean only per-build diagnostic directories inside Jenkins workspace
                    rm -rf "${LOGS_DIR}" "${SCREENSHOTS_DIR}"
                    mkdir -p "${LOGS_DIR}" "${SCREENSHOTS_DIR}"

                    # Verify persistent authenticated browser profile exists and is accessible
                    if [ ! -d "${BROWSER_PROFILE_DIR}" ] || [ ! -f "${BROWSER_PROFILE_DIR}/Local State" ]; then
                        echo "ERROR: Persistent browser profile not initialized at ${BROWSER_PROFILE_DIR}"
                        echo "Run 'npm run auth:setup' interactively in your local terminal first."
                        exit 1
                    fi
                    echo "Persistent browser profile verified at ${BROWSER_PROFILE_DIR}"
                '''
            }
        }

        stage('Install Dependencies') {
            steps {
                sh '''
                    set -euo pipefail
                    npm ci
                '''
            }
        }

        stage('Validate Config & Resume') {
            steps {
                sh '''
                    set -euo pipefail
                    npm run validate:env
                '''
            }
        }

        stage('Upload Resume to Naukri') {
            steps {
                sh '''
                    set -euo pipefail
                    npm run upload:resume
                '''
            }
        }

        stage('Health Check') {
            steps {
                sh '''
                    set -euo pipefail
                    npm run health
                '''
            }
        }
    }

    post {
        always {
            archiveArtifacts artifacts: 'logs/**,screenshots/**', allowEmptyArchive: true, fingerprint: false
        }
        success {
            echo 'Naukri resume upload completed and verified successfully.'
        }
        failure {
            echo 'Naukri resume upload failed. Inspect archived logs/screenshots. If session expired or OTP/CAPTCHA was requested, run `npm run auth:setup` locally.'
        }
    }
}
