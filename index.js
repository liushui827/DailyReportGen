const fs = require('fs');
const path = require('path');
const simpleGit = require('simple-git');
const dayjs = require('dayjs');
const config = require('./config');

async function getProjectCommits(project) {
    const git = simpleGit(project.path);
    const options = [
        '--after', config.startDate,
        '--before', config.endDate,
        '--no-merges',
        project.branch
    ];

    if (project.author) {
        options.push('--author', project.author);
    }

    try {
        const logs = await git.log(options);
        return logs.all.map(commit => ({
            project: project.name,
            author: commit.author_name,
            date: dayjs(commit.date).format('YYYY-MM-DD HH:mm:ss'),
            message: commit.message,
            hash: commit.hash.substring(0, 7)
        }));
    } catch (error) {
        console.error(`Error reading project ${project.name}:`, error.message);
        return [];
    }
}

async function main() {
    console.log('Starting commit extraction...');

    if (!fs.existsSync(config.outputPath)) {
        fs.mkdirSync(config.outputPath, { recursive: true });
    }

    let allCommits = [];

    for (const project of config.projects) {
        console.log(`Processing project: ${project.name}...`);
        const commits = await getProjectCommits(project);

        // Generate individual report
        const projectReport = commits.map(c => `[${c.date}] [${c.hash}] ${c.message}`).join('\n');
        fs.writeFileSync(path.join(config.outputPath, `${project.name}_commits.txt`), projectReport);

        allCommits = allCommits.concat(commits);
        console.log(`Found ${commits.length} commits for ${project.name}`);
    }

    // Sort all commits by date (oldest first for the requested format)
    allCommits.sort((a, b) => dayjs(a.date).unix() - dayjs(b.date).unix());

    // Generate summary report in the requested format
    const commitsByDate = {};
    allCommits.forEach(c => {
        const dateStr = dayjs(c.date).format('YYYY-MM-DD');
        if (!commitsByDate[dateStr]) {
            commitsByDate[dateStr] = {};
        }
        if (!commitsByDate[dateStr][c.project]) {
            commitsByDate[dateStr][c.project] = [];
        }
        commitsByDate[dateStr][c.project].push(c.message);
    });

    let summaryReport = "";
    Object.keys(commitsByDate).sort((a, b) => dayjs(b).unix() - dayjs(a).unix()).forEach(date => {
        summaryReport += `${date}:\n`;
        Object.keys(commitsByDate[date]).forEach(project => {
            summaryReport += `  ${project}:\n`;
            commitsByDate[date][project].forEach((msg, index) => {
                summaryReport += `    ${index + 1}. ${msg}\n`;
            });
        });
    });

    const summaryFile = path.join(config.outputPath, 'summary_report.txt');
    fs.writeFileSync(summaryFile, summaryReport);

    console.log('\n-----------------------------------');
    console.log(`Extraction complete!`);
    console.log(`Total commits found: ${allCommits.length}`);
    console.log(`Reports saved to: ${path.resolve(config.outputPath)}`);
    console.log('-----------------------------------\n');
}

main().catch(err => {
    console.error('Fatal error:', err);
});
